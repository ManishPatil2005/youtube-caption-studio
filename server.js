const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { put, del } = require('@vercel/blob');
const { handleUpload } = require('@vercel/blob/client');

const { generateAss, generateSrt, parseSrt } = require('./lib/assGenerator');
const { probeVideo, extractAudio, renderVideo } = require('./lib/ffmpegRunner');
const { transcribeWithGemini } = require('./lib/geminiTranscribe');

const app = express();
const PORT = process.env.PORT || 3456;

const IS_VERCEL = Boolean(process.env.VERCEL);
const HAS_BLOB = Boolean(process.env.BLOB_READ_WRITE_TOKEN);
const WORK_DIR = IS_VERCEL
  ? path.join('/tmp', 'yt-caption-studio')
  : path.join(__dirname, 'work');
const ASSETS_DIR = path.join(__dirname, 'assets');
fs.mkdirSync(WORK_DIR, { recursive: true });

app.use(express.json({ limit: '4mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  dest: path.join(WORK_DIR, '_tmp'),
  limits: { fileSize: 500 * 1024 * 1024 },
});

const jobs = new Map();

function createJobDir(jobId) {
  const dir = path.join(WORK_DIR, jobId);
  fs.mkdirSync(dir, { recursive: true });
  const srcFonts = path.join(ASSETS_DIR, 'fonts');
  const dstFonts = path.join(dir, 'fonts');
  if (fs.existsSync(srcFonts) && !fs.existsSync(dstFonts)) {
    fs.mkdirSync(dstFonts, { recursive: true });
    for (const f of fs.readdirSync(srcFonts)) {
      fs.copyFileSync(path.join(srcFonts, f), path.join(dstFonts, f));
    }
  }
  return dir;
}

async function downloadToFile(url, destPath) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch file (${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return destPath;
}

function resolveTargetDimensions(format, meta) {
  let targetWidth = 1080;
  let targetHeight = 1920;
  if (format === 'landscape') {
    targetWidth = 1920;
    targetHeight = 1080;
  } else if (format === 'original') {
    targetWidth = meta.width % 2 === 0 ? meta.width : meta.width + 1;
    targetHeight = meta.height % 2 === 0 ? meta.height : meta.height + 1;
    if (targetWidth < 720 && targetHeight < 720) {
      const scale = Math.ceil(720 / Math.min(targetWidth, targetHeight));
      targetWidth *= scale;
      targetHeight *= scale;
    }
  }
  return { targetWidth, targetHeight };
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    hasEnvGeminiKey: Boolean(process.env.GEMINI_API_KEY),
    blobEnabled: HAS_BLOB,
    isVercel: IS_VERCEL,
  });
});

app.get('/api/default-logo', (_req, res) => {
  const logoPath = path.join(ASSETS_DIR, 'default-logo.jpg');
  if (!fs.existsSync(logoPath)) {
    return res.status(404).json({ error: 'Default logo not found' });
  }
  res.sendFile(logoPath);
});

/**
 * Client-side direct upload token endpoint for Vercel Blob (bypasses 4.5 MB limit).
 */
app.post('/api/blob-upload', async (req, res) => {
  try {
    const jsonResponse = await handleUpload({
      body: req.body,
      request: req,
      onBeforeGenerateToken: async () => ({
        allowedContentTypes: [
          'video/mp4',
          'video/quicktime',
          'video/webm',
          'video/x-matroska',
          'image/png',
          'image/jpeg',
          'image/webp',
        ],
        addRandomSuffix: true,
      }),
      onUploadCompleted: async () => {},
    });
    res.json(jsonResponse);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * Probe a video already uploaded to Vercel Blob.
 */
app.post('/api/probe-url', async (req, res) => {
  const jobId = crypto.randomUUID().slice(0, 12);
  const jobDir = createJobDir(jobId);
  try {
    const { videoUrl, filename = 'video.mp4' } = req.body || {};
    if (!videoUrl) return res.status(400).json({ error: 'videoUrl is required.' });
    const ext = path.extname(filename) || '.mp4';
    const inputPath = path.join(jobDir, `input${ext}`);
    await downloadToFile(videoUrl, inputPath);
    const meta = await probeVideo(inputPath);
    res.json({ jobId, videoUrl, filename, ...meta });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
});

/**
 * Local-mode upload & probe (when BLOB_READ_WRITE_TOKEN is not configured).
 */
app.post('/api/probe', upload.single('video'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No video file uploaded.' });
    }
    const jobId = crypto.randomUUID().slice(0, 12);
    const jobDir = createJobDir(jobId);
    const ext = path.extname(req.file.originalname) || '.mp4';
    const inputPath = path.join(jobDir, `input${ext}`);
    fs.renameSync(req.file.path, inputPath);

    const meta = await probeVideo(inputPath);
    jobs.set(jobId, {
      id: jobId,
      dir: jobDir,
      inputPath,
      meta,
      status: 'uploaded',
      progress: 0,
    });

    res.json({ jobId, ...meta, filename: req.file.originalname });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Auto-transcribe uploaded video using Gemini API.
 */
app.post('/api/transcribe', async (req, res) => {
  let tempDir = null;
  try {
    const { jobId, videoUrl, apiKey, targetLanguage = 'English' } = req.body || {};
    const key = (apiKey || process.env.GEMINI_API_KEY || '').trim();
    if (!key) {
      return res.status(400).json({
        error: 'Gemini API key is required for auto-captioning. Enter your key or add captions manually / import SRT.',
      });
    }

    let inputPath = null;
    let audioPath = null;

    if (videoUrl) {
      tempDir = createJobDir(`tr-${crypto.randomUUID().slice(0, 8)}`);
      inputPath = path.join(tempDir, 'input.mp4');
      await downloadToFile(videoUrl, inputPath);
      audioPath = path.join(tempDir, 'audio.mp3');
    } else {
      const job = jobs.get(jobId);
      if (!job || !fs.existsSync(job.inputPath)) {
        return res.status(404).json({ error: 'Uploaded video not found. Please upload again.' });
      }
      if (!job.meta.hasAudio) {
        return res.status(400).json({ error: 'This video has no audio track to transcribe.' });
      }
      inputPath = job.inputPath;
      audioPath = path.join(job.dir, 'audio.mp3');
    }

    await extractAudio(inputPath, audioPath);
    const segments = await transcribeWithGemini({
      audioPath,
      apiKey: key,
      targetLanguage,
    });

    res.json({ segments });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

/**
 * Parse an uploaded or pasted SRT string into structured segments.
 */
app.post('/api/parse-srt', (req, res) => {
  try {
    const { srtText } = req.body || {};
    const segments = parseSrt(srtText || '');
    res.json({ segments });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * Render final video.
 * - In Vercel Blob mode (videoUrl + BLOB_READ_WRITE_TOKEN): runs synchronously in Fluid Compute
 *   (up to 300s), uploads output MP4 & SRT to Vercel Blob, and returns the Blob URLs directly.
 * - In Local mode: runs asynchronously and returns { jobId } for polling.
 */
app.post(
  '/api/render',
  upload.fields([{ name: 'video', maxCount: 1 }, { name: 'logo', maxCount: 1 }]),
  async (req, res) => {
    const body = req.body || {};

    let segments = [];
    try {
      if (typeof body.segments === 'string') segments = JSON.parse(body.segments);
      else if (Array.isArray(body.segments)) segments = body.segments;
    } catch {
      return res.status(400).json({ error: 'Invalid segments JSON.' });
    }

    // --- VERCEL BLOB MODE ---
    if (HAS_BLOB && body.videoUrl) {
      const jobId = crypto.randomUUID().slice(0, 12);
      const jobDir = createJobDir(jobId);
      try {
        const inputPath = path.join(jobDir, 'input.mp4');
        await downloadToFile(body.videoUrl, inputPath);
        const meta = await probeVideo(inputPath);

        let logoPath = null;
        if (body.logoUrl) {
          logoPath = path.join(jobDir, 'logo.png');
          await downloadToFile(body.logoUrl, logoPath);
        } else if (body.useDefaultLogo === 'true' || body.useDefaultLogo === true) {
          const defaultLogo = path.join(ASSETS_DIR, 'default-logo.jpg');
          if (fs.existsSync(defaultLogo)) {
            logoPath = path.join(jobDir, 'logo.jpg');
            fs.copyFileSync(defaultLogo, logoPath);
          }
        }

        const { targetWidth, targetHeight } = resolveTargetDimensions(body.format || 'shorts', meta);
        const assContent = generateAss(segments, {
          width: targetWidth,
          height: targetHeight,
          highlightColorBgr: body.highlightColor || 'E8337B',
          captionStyle: body.captionStyle || 'highlight',
        });

        const assFilename = 'captions.ass';
        fs.writeFileSync(path.join(jobDir, assFilename), assContent, 'utf8');
        const srtContent = generateSrt(segments);
        const outputPath = path.join(jobDir, 'output.mp4');

        await renderVideo({
          jobDir,
          inputVideoPath: inputPath,
          logoPath,
          assFilename,
          outputVideoPath: outputPath,
          duration: meta.duration,
          hasAudio: meta.hasAudio,
          targetWidth,
          targetHeight,
          colorGrade: body.colorGrade !== 'false' && body.colorGrade !== false,
          normalizeAudio: body.normalizeAudio !== 'false' && body.normalizeAudio !== false,
          fadeEdges: body.fadeEdges !== 'false' && body.fadeEdges !== false,
          logoPosition: body.logoPosition || 'top-left',
          logoWidth: Number(body.logoWidth) || Math.round(targetWidth * 0.25),
        });

        const mp4Buffer = fs.readFileSync(outputPath);
        const [mp4Blob, srtBlob] = await Promise.all([
          put(`renders/youtube-captioned-${jobId}.mp4`, mp4Buffer, {
            access: 'public',
            contentType: 'video/mp4',
          }),
          put(`renders/captions-${jobId}.srt`, srtContent, {
            access: 'public',
            contentType: 'text/plain; charset=utf-8',
          }),
        ]);

        // Wipe uploaded source video & custom logo from Blob immediately after render
        const toDelete = [body.videoUrl, body.logoUrl].filter(Boolean);
        if (toDelete.length > 0) {
          del(toDelete).catch(() => {});
        }

        return res.json({
          jobId,
          status: 'done',
          progress: 100,
          streamUrl: mp4Blob.url,
          downloadUrl: mp4Blob.url,
          srtUrl: srtBlob.url,
        });
      } catch (err) {
        return res.status(500).json({ error: err.message });
      } finally {
        fs.rmSync(jobDir, { recursive: true, force: true });
      }
    }

    // --- LOCAL MODE ---
    try {
      let jobId = body.jobId;
      let job = jobId ? jobs.get(jobId) : null;

      if (!job) {
        const videoFile = req.files?.video?.[0];
        if (!videoFile) {
          return res.status(400).json({ error: 'Please upload a video first.' });
        }
        jobId = crypto.randomUUID().slice(0, 12);
        const jobDir = createJobDir(jobId);
        const ext = path.extname(videoFile.originalname) || '.mp4';
        const inputPath = path.join(jobDir, `input${ext}`);
        fs.renameSync(videoFile.path, inputPath);
        const meta = await probeVideo(inputPath);
        job = { id: jobId, dir: jobDir, inputPath, meta, status: 'uploaded', progress: 0 };
        jobs.set(jobId, job);
      }

      let logoPath = null;
      if (req.files?.logo?.[0]) {
        const logoFile = req.files.logo[0];
        const logoExt = path.extname(logoFile.originalname) || '.png';
        logoPath = path.join(job.dir, `logo${logoExt}`);
        fs.renameSync(logoFile.path, logoPath);
      } else if (body.useDefaultLogo === 'true' || body.useDefaultLogo === true) {
        const defaultLogo = path.join(ASSETS_DIR, 'default-logo.jpg');
        if (fs.existsSync(defaultLogo)) {
          logoPath = path.join(job.dir, 'logo.jpg');
          fs.copyFileSync(defaultLogo, logoPath);
        }
      }

      const { targetWidth, targetHeight } = resolveTargetDimensions(body.format || 'shorts', job.meta);
      const assContent = generateAss(segments, {
        width: targetWidth,
        height: targetHeight,
        highlightColorBgr: body.highlightColor || 'E8337B',
        captionStyle: body.captionStyle || 'highlight',
      });

      const assFilename = 'captions.ass';
      fs.writeFileSync(path.join(job.dir, assFilename), assContent, 'utf8');
      const srtPath = path.join(job.dir, 'captions.srt');
      fs.writeFileSync(srtPath, generateSrt(segments), 'utf8');

      const outputPath = path.join(job.dir, 'output.mp4');
      job.status = 'rendering';
      job.progress = 1;
      job.error = null;
      job.outputPath = outputPath;
      job.srtPath = srtPath;

      renderVideo({
        jobDir: job.dir,
        inputVideoPath: job.inputPath,
        logoPath,
        assFilename,
        outputVideoPath: outputPath,
        duration: job.meta.duration,
        hasAudio: job.meta.hasAudio,
        targetWidth,
        targetHeight,
        colorGrade: body.colorGrade !== 'false' && body.colorGrade !== false,
        normalizeAudio: body.normalizeAudio !== 'false' && body.normalizeAudio !== false,
        fadeEdges: body.fadeEdges !== 'false' && body.fadeEdges !== false,
        logoPosition: body.logoPosition || 'top-left',
        logoWidth: Number(body.logoWidth) || Math.round(targetWidth * 0.25),
        onProgress: (pct) => {
          job.progress = pct;
        },
      })
        .then(() => {
          job.status = 'done';
          job.progress = 100;
        })
        .catch((err) => {
          job.status = 'error';
          job.error = err.message;
        });

      res.json({ jobId });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

app.get('/api/jobs/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json({
    jobId: job.id,
    status: job.status,
    progress: job.progress,
    error: job.error || null,
    streamUrl: job.status === 'done' ? `/api/jobs/${job.id}/stream` : null,
    downloadUrl: job.status === 'done' ? `/api/jobs/${job.id}/download` : null,
    srtUrl: job.status === 'done' ? `/api/jobs/${job.id}/srt` : null,
  });
});

app.get('/api/jobs/:jobId/stream', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || !job.outputPath || !fs.existsSync(job.outputPath)) {
    return res.status(404).send('Not ready');
  }
  res.sendFile(job.outputPath);
});

app.get('/api/jobs/:jobId/download', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || !job.outputPath || !fs.existsSync(job.outputPath)) {
    return res.status(404).send('Not ready');
  }
  res.download(job.outputPath, `youtube-captioned-${job.id}.mp4`);
});

app.get('/api/jobs/:jobId/srt', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || !job.srtPath || !fs.existsSync(job.srtPath)) {
    return res.status(404).send('Not ready');
  }
  res.download(job.srtPath, `captions-${job.id}.srt`);
});

/**
 * Wipe session files from Vercel Blob and/or local temp storage when done.
 */
app.post('/api/cleanup', async (req, res) => {
  try {
    let payload = req.body;
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch { payload = {}; }
    }
    const { urls = [], jobId } = payload || {};
    if (HAS_BLOB && Array.isArray(urls) && urls.length > 0) {
      const validUrls = urls.filter((u) => typeof u === 'string' && u.startsWith('http'));
      if (validUrls.length > 0) {
        await del(validUrls).catch(() => {});
      }
    }
    if (jobId && jobs.has(jobId)) {
      const job = jobs.get(jobId);
      if (job?.dir && fs.existsSync(job.dir)) {
        fs.rmSync(job.dir, { recursive: true, force: true });
      }
      jobs.delete(jobId);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`YouTube Caption Studio running at http://localhost:${PORT}`);
  });
}

module.exports = app;

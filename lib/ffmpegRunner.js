const { spawn } = require('child_process');
const path = require('path');
const ffmpegPath = require('ffmpeg-static');

/**
 * Probe video metadata (duration, width, height, hasAudio) using ffmpeg stderr.
 */
function probeVideo(inputPath) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, ['-i', inputPath]);
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    proc.on('error', reject);
    proc.on('close', () => {
      const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      let duration = 0;
      if (durMatch) {
        duration =
          Number(durMatch[1]) * 3600 +
          Number(durMatch[2]) * 60 +
          Number(durMatch[3]);
      }
      const resMatch = stderr.match(/Video:.*?,\s*(\d{2,5})x(\d{2,5})/);
      const width = resMatch ? Number(resMatch[1]) : 1080;
      const height = resMatch ? Number(resMatch[2]) : 1920;
      const hasAudio = /Audio:/.test(stderr);
      resolve({ duration, width, height, hasAudio });
    });
  });
}

/**
 * Extract lightweight audio track (MP3) for AI transcription.
 */
function extractAudio(inputPath, outputAudioPath) {
  return new Promise((resolve, reject) => {
    const args = [
      '-y',
      '-i', inputPath,
      '-vn',
      '-ac', '1',
      '-ar', '16000',
      '-b:a', '48k',
      outputAudioPath,
    ];
    const proc = spawn(ffmpegPath, args);
    let err = '';
    proc.stderr.on('data', (d) => { err += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(outputAudioPath);
      else reject(new Error(`Audio extraction failed (code ${code}): ${err.slice(-400)}`));
    });
  });
}

/**
 * Render final video with scaling, color grading, corner logo, and ASS captions.
 */
function renderVideo({
  jobDir,
  inputVideoPath,
  logoPath,
  assFilename,
  outputVideoPath,
  duration,
  hasAudio,
  targetWidth,
  targetHeight,
  colorGrade = true,
  normalizeAudio = true,
  fadeEdges = true,
  logoPosition = 'top-left',
  logoWidth = 260,
  onProgress,
}) {
  return new Promise((resolve, reject) => {
    const vFilters = [];

    // 1. Scale & crop to target resolution
    vFilters.push(
      `scale=${targetWidth}:${targetHeight}:flags=lanczos:force_original_aspect_ratio=increase,crop=${targetWidth}:${targetHeight}`
    );

    // 2. Color grading (fast eq + colorbalance)
    if (colorGrade) {
      vFilters.push(
        'eq=contrast=1.10:brightness=0.04:saturation=1.20:gamma=1.05,colorbalance=rs=0.02:gs=0.01:bs=-0.02'
      );
    }

    // 3. Fade in / out
    if (fadeEdges && duration > 1.2) {
      const fadeOutStart = Math.max(0.5, duration - 0.5).toFixed(2);
      vFilters.push(`fade=t=in:st=0:d=0.35,fade=t=out:st=${fadeOutStart}:d=0.5`);
    }

    const args = ['-y', '-i', inputVideoPath];
    let filterComplex = '';

    if (logoPath) {
      args.push('-i', logoPath);
      const padX = Math.round(targetWidth * 0.026);
      const padY = Math.round(targetHeight * 0.025);
      let overlayPos = `${padX}:${padY}`;
      if (logoPosition === 'top-right') {
        overlayPos = `W-w-${padX}:${padY}`;
      } else if (logoPosition === 'bottom-left') {
        overlayPos = `${padX}:H-h-${padY}`;
      } else if (logoPosition === 'bottom-right') {
        overlayPos = `W-w-${padX}:H-h-${padY}`;
      }

      filterComplex =
        `[0:v]${vFilters.join(',')}[bg];` +
        `[1:v]scale=${logoWidth}:-1:flags=lanczos[logo];` +
        `[bg][logo]overlay=${overlayPos}[withlogo];` +
        `[withlogo]ass=${assFilename}:fontsdir=fonts[outv]`;
    } else {
      filterComplex = `[0:v]${vFilters.join(',')},ass=${assFilename}:fontsdir=fonts[outv]`;
    }

    args.push('-filter_complex', filterComplex, '-map', '[outv]');

    if (hasAudio) {
      args.push('-map', '0:a');
      const aFilters = [];
      if (normalizeAudio) {
        aFilters.push('highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11');
      }
      if (fadeEdges && duration > 1.2) {
        const fadeOutStart = Math.max(0.5, duration - 0.5).toFixed(2);
        aFilters.push(`afade=t=in:st=0:d=0.25,afade=t=out:st=${fadeOutStart}:d=0.5`);
      }
      if (aFilters.length > 0) {
        args.push('-af', aFilters.join(','));
      }
      args.push('-c:a', 'aac', '-b:a', '192k');
    }

    args.push(
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '21',
      '-r', '30',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outputVideoPath
    );

    const proc = spawn(ffmpegPath, args, { cwd: jobDir });
    let errTail = '';

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      errTail = (errTail + text).slice(-2500);
      if (duration > 0 && onProgress) {
        const match = text.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (match) {
          const cur =
            Number(match[1]) * 3600 +
            Number(match[2]) * 60 +
            Number(match[3]);
          const pct = Math.min(99, Math.max(1, Math.round((cur / duration) * 100)));
          onProgress(pct);
        }
      }
    });

    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) {
        if (onProgress) onProgress(100);
        resolve(outputVideoPath);
      } else {
        reject(new Error(`FFmpeg render failed (code ${code}): ${errTail}`));
      }
    });
  });
}

module.exports = {
  probeVideo,
  extractAudio,
  renderVideo,
};

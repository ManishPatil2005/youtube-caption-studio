const state = {
  blobEnabled: false,
  jobId: null,
  videoFile: null,
  videoUrl: null,
  logoFile: null,
  logoUrl: null,
  renderedMp4Url: null,
  renderedSrtUrl: null,
  highlightColor: 'E8337B',
  segments: [],
};

const els = {
  serverStatus: document.getElementById('serverStatus'),
  videoDropzone: document.getElementById('videoDropzone'),
  videoInput: document.getElementById('videoInput'),
  videoDropText: document.getElementById('videoDropText'),
  videoMeta: document.getElementById('videoMeta'),
  useDefaultLogo: document.getElementById('useDefaultLogo'),
  logoInput: document.getElementById('logoInput'),
  logoPreview: document.getElementById('logoPreview'),
  clearLogoBtn: document.getElementById('clearLogoBtn'),
  logoPosition: document.getElementById('logoPosition'),
  logoWidth: document.getElementById('logoWidth'),
  logoWidthVal: document.getElementById('logoWidthVal'),
  formatSelect: document.getElementById('formatSelect'),
  captionStyle: document.getElementById('captionStyle'),
  colorSwatches: document.getElementById('colorSwatches'),
  colorGrade: document.getElementById('colorGrade'),
  normalizeAudio: document.getElementById('normalizeAudio'),
  fadeEdges: document.getElementById('fadeEdges'),
  srtInput: document.getElementById('srtInput'),
  addRowBtn: document.getElementById('addRowBtn'),
  targetLang: document.getElementById('targetLang'),
  geminiKey: document.getElementById('geminiKey'),
  autoCaptionBtn: document.getElementById('autoCaptionBtn'),
  aiHint: document.getElementById('aiHint'),
  captionList: document.getElementById('captionList'),
  instantSrtBtn: document.getElementById('instantSrtBtn'),
  renderBtn: document.getElementById('renderBtn'),
  progressWrap: document.getElementById('progressWrap'),
  progressFill: document.getElementById('progressFill'),
  progressLabel: document.getElementById('progressLabel'),
  resultWrap: document.getElementById('resultWrap'),
  resultVideo: document.getElementById('resultVideo'),
  downloadMp4: document.getElementById('downloadMp4'),
  openMp4Tab: document.getElementById('openMp4Tab'),
  downloadSrt: document.getElementById('downloadSrt'),
};

// Detect whether Vercel Blob is enabled on the backend
fetch('/api/health')
  .then((r) => r.json())
  .then((info) => {
    state.blobEnabled = Boolean(info.blobEnabled);
    if (info.isVercel && !info.blobEnabled) {
      els.serverStatus.textContent = 'Connect Vercel Blob to enable uploads';
    } else if (info.blobEnabled) {
      els.serverStatus.textContent = 'Cloud Ready (Vercel Blob)';
    }
  })
  .catch(() => {});

// Ensure no API key or script is ever persisted across sessions
try {
  localStorage.removeItem('yt_studio_gemini_key');
} catch {}

function renderCaptionRows() {
  els.captionList.innerHTML = '';
  state.segments.forEach((seg, idx) => {
    const row = document.createElement('div');
    row.className = 'cap-row';

    const startIn = document.createElement('input');
    startIn.type = 'number';
    startIn.step = '0.1';
    startIn.min = '0';
    startIn.value = seg.start;
    startIn.title = 'Start (sec)';
    startIn.addEventListener('input', () => {
      state.segments[idx].start = parseFloat(startIn.value) || 0;
    });

    const endIn = document.createElement('input');
    endIn.type = 'number';
    endIn.step = '0.1';
    endIn.min = '0';
    endIn.value = seg.end;
    endIn.title = 'End (sec)';
    endIn.addEventListener('input', () => {
      state.segments[idx].end = parseFloat(endIn.value) || 0;
    });

    const textIn = document.createElement('input');
    textIn.type = 'text';
    textIn.value = seg.text;
    textIn.placeholder = 'Caption text...';
    textIn.addEventListener('input', () => {
      state.segments[idx].text = textIn.value;
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'del-btn';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', () => {
      state.segments.splice(idx, 1);
      renderCaptionRows();
    });

    row.append(startIn, endIn, textIn, delBtn);
    els.captionList.appendChild(row);
  });
}

renderCaptionRows();

async function handleVideoUpload(file) {
  if (!file) return;
  state.videoFile = file;
  state.videoUrl = null;
  els.serverStatus.textContent = 'Uploading video...';
  els.videoDropText.innerHTML = `<strong>${file.name}</strong><span>Uploading &amp; analyzing...</span>`;

  try {
    let data;
    if (state.blobEnabled && window.VercelBlobClient?.upload) {
      const blob = await window.VercelBlobClient.upload(`uploads/${Date.now()}-${file.name}`, file, {
        access: 'public',
        handleUploadUrl: '/api/blob-upload',
      });
      state.videoUrl = blob.url;
      const res = await fetch('/api/probe-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoUrl: blob.url, filename: file.name }),
      });
      data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Probe failed');
    } else {
      const fd = new FormData();
      fd.append('video', file);
      const res = await fetch('/api/probe', { method: 'POST', body: fd });
      data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
    }

    state.jobId = data.jobId;
    els.videoDropText.innerHTML = `<strong>${file.name}</strong><span>Ready to edit</span>`;
    els.videoMeta.classList.remove('hidden');
    els.videoMeta.textContent = `Duration: ${data.duration.toFixed(2)}s • Resolution: ${data.width}×${data.height} • Audio: ${data.hasAudio ? 'Yes' : 'No'}`;
    els.renderBtn.disabled = false;
    els.serverStatus.textContent = 'Video Loaded';
  } catch (err) {
    els.serverStatus.textContent = 'Error';
    alert(err.message);
  }
}

els.videoInput.addEventListener('change', (e) => handleVideoUpload(e.target.files[0]));
els.videoDropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.videoDropzone.classList.add('drag');
});
els.videoDropzone.addEventListener('dragleave', () => els.videoDropzone.classList.remove('drag'));
els.videoDropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.videoDropzone.classList.remove('drag');
  if (e.dataTransfer.files[0]) handleVideoUpload(e.dataTransfer.files[0]);
});

els.logoInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  state.logoFile = file;
  state.logoUrl = null;
  els.useDefaultLogo.checked = false;
  els.logoPreview.src = URL.createObjectURL(file);
  els.logoPreview.classList.remove('hidden');
  els.clearLogoBtn.classList.remove('hidden');

  if (state.blobEnabled && window.VercelBlobClient?.upload) {
    try {
      const blob = await window.VercelBlobClient.upload(`logos/${Date.now()}-${file.name}`, file, {
        access: 'public',
        handleUploadUrl: '/api/blob-upload',
      });
      state.logoUrl = blob.url;
    } catch (err) {
      alert('Logo upload failed: ' + err.message);
    }
  }
});

els.useDefaultLogo.addEventListener('change', () => {
  if (els.useDefaultLogo.checked) {
    state.logoFile = null;
    state.logoUrl = null;
    els.logoPreview.src = '/api/default-logo';
    els.logoPreview.classList.remove('hidden');
    els.clearLogoBtn.classList.add('hidden');
  } else if (!state.logoFile) {
    els.logoPreview.classList.add('hidden');
  }
});

els.clearLogoBtn.addEventListener('click', () => {
  state.logoFile = null;
  state.logoUrl = null;
  els.logoInput.value = '';
  els.useDefaultLogo.checked = false;
  els.logoPreview.classList.add('hidden');
  els.clearLogoBtn.classList.add('hidden');
});

els.logoWidth.addEventListener('input', () => {
  els.logoWidthVal.textContent = els.logoWidth.value;
});

els.colorSwatches.addEventListener('click', (e) => {
  const btn = e.target.closest('.swatch');
  if (!btn) return;
  document.querySelectorAll('.swatch').forEach((s) => s.classList.remove('active'));
  btn.classList.add('active');
  state.highlightColor = btn.dataset.bgr;
});

els.addRowBtn.addEventListener('click', () => {
  const last = state.segments[state.segments.length - 1];
  const nextStart = last ? Number((last.end + 0.1).toFixed(2)) : 0;
  state.segments.push({ start: nextStart, end: Number((nextStart + 2.5).toFixed(2)), text: '' });
  renderCaptionRows();
});

els.srtInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const srtText = await file.text();
  const res = await fetch('/api/parse-srt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ srtText }),
  });
  const data = await res.json();
  if (data.segments?.length) {
    state.segments = data.segments;
    renderCaptionRows();
    els.aiHint.textContent = `Imported ${data.segments.length} caption segments from ${file.name}.`;
  }
});

els.autoCaptionBtn.addEventListener('click', async () => {
  if (!state.jobId && !state.videoUrl) {
    alert('Please upload a video first.');
    return;
  }
  els.autoCaptionBtn.disabled = true;
  els.aiHint.textContent = 'Extracting audio & generating captions with Gemini...';
  els.serverStatus.textContent = 'Transcribing...';

  try {
    const res = await fetch('/api/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: state.jobId,
        videoUrl: state.videoUrl,
        apiKey: els.geminiKey.value.trim(),
        targetLanguage: els.targetLang.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Transcription failed');
    state.segments = data.segments;
    renderCaptionRows();
    els.aiHint.textContent = `Generated ${data.segments.length} caption segments in ${els.targetLang.value}.`;
    els.serverStatus.textContent = 'Captions Ready';
  } catch (err) {
    els.aiHint.textContent = err.message;
    els.serverStatus.textContent = 'Error';
  } finally {
    els.autoCaptionBtn.disabled = false;
  }
});

function toSrtTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)},${pad(ms >= 1000 ? 999 : ms, 3)}`;
}

els.instantSrtBtn.addEventListener('click', () => {
  const srt = state.segments
    .map((seg, i) => `${i + 1}\n${toSrtTime(seg.start)} --> ${toSrtTime(seg.end)}\n${String(seg.text || '').trim()}\n`)
    .join('\n');
  const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'youtube-captions.srt';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

async function forceDownload(url, filename, btn) {
  const origText = btn.textContent;
  btn.textContent = 'Downloading...';
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Download failed');
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
  } catch {
    window.open(url, '_blank');
  } finally {
    btn.textContent = origText;
  }
}

els.downloadMp4.addEventListener('click', (e) => {
  e.preventDefault();
  if (els.downloadMp4.href) forceDownload(els.downloadMp4.href, 'youtube-captioned.mp4', els.downloadMp4);
});

els.downloadSrt.addEventListener('click', (e) => {
  e.preventDefault();
  if (els.downloadSrt.href) forceDownload(els.downloadSrt.href, 'captions.srt', els.downloadSrt);
});

function wipeSessionOnUnload() {
  const urls = [state.videoUrl, state.logoUrl, state.renderedMp4Url, state.renderedSrtUrl].filter(Boolean);
  if (urls.length === 0 && !state.jobId) return;
  const payload = JSON.stringify({ urls, jobId: state.jobId });
  if (navigator.sendBeacon) {
    navigator.sendBeacon('/api/cleanup', new Blob([payload], { type: 'application/json' }));
  } else {
    fetch('/api/cleanup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true }).catch(() => {});
  }
}

window.addEventListener('beforeunload', wipeSessionOnUnload);

function showResult(status) {
  els.serverStatus.textContent = 'Done!';
  els.renderBtn.disabled = false;
  els.progressFill.style.width = '100%';
  els.progressLabel.textContent = '100%';
  state.renderedMp4Url = status.downloadUrl;
  state.renderedSrtUrl = status.srtUrl;
  state.videoUrl = null;
  state.logoUrl = null;
  els.resultVideo.src = status.streamUrl.includes('?') ? status.streamUrl : `${status.streamUrl}?t=${Date.now()}`;
  els.resultVideo.load();
  els.downloadMp4.href = status.downloadUrl;
  els.openMp4Tab.href = status.downloadUrl;
  els.downloadSrt.href = status.srtUrl;
  els.resultWrap.classList.remove('hidden');
}

els.renderBtn.addEventListener('click', async () => {
  if (!state.jobId && !state.videoUrl) return;
  els.renderBtn.disabled = true;
  els.progressWrap.classList.remove('hidden');
  els.resultWrap.classList.add('hidden');
  els.progressFill.style.width = '10%';
  els.progressLabel.textContent = state.blobEnabled ? 'Rendering on Vercel...' : '10%';
  els.serverStatus.textContent = 'Rendering...';

  try {
    let data;
    if (state.blobEnabled && state.videoUrl) {
      const res = await fetch('/api/render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoUrl: state.videoUrl,
          logoUrl: state.logoUrl,
          useDefaultLogo: els.useDefaultLogo.checked,
          segments: state.segments,
          format: els.formatSelect.value,
          captionStyle: els.captionStyle.value,
          highlightColor: state.highlightColor,
          logoPosition: els.logoPosition.value,
          logoWidth: Number(els.logoWidth.value),
          colorGrade: els.colorGrade.checked,
          normalizeAudio: els.normalizeAudio.checked,
          fadeEdges: els.fadeEdges.checked,
        }),
      });
      const rawText = await res.text();
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(`Render failed (${res.status}): ${rawText.slice(0, 200)}`);
      }
      if (!res.ok) throw new Error(data.error || 'Render failed');
      if (data.status === 'done') {
        showResult(data);
        return;
      }
    } else {
      const fd = new FormData();
      fd.append('jobId', state.jobId);
      fd.append('useDefaultLogo', String(els.useDefaultLogo.checked));
      if (state.logoFile) fd.append('logo', state.logoFile);
      fd.append('segments', JSON.stringify(state.segments));
      fd.append('format', els.formatSelect.value);
      fd.append('captionStyle', els.captionStyle.value);
      fd.append('highlightColor', state.highlightColor);
      fd.append('logoPosition', els.logoPosition.value);
      fd.append('logoWidth', els.logoWidth.value);
      fd.append('colorGrade', String(els.colorGrade.checked));
      fd.append('normalizeAudio', String(els.normalizeAudio.checked));
      fd.append('fadeEdges', String(els.fadeEdges.checked));

      const res = await fetch('/api/render', { method: 'POST', body: fd });
      const rawText = await res.text();
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(`Render failed (${res.status}): ${rawText.slice(0, 200)}`);
      }
      if (!res.ok) throw new Error(data.error || 'Render failed');
    }

    const poll = setInterval(async () => {
      const r = await fetch(`/api/jobs/${data.jobId}`);
      const status = await r.json();
      els.progressFill.style.width = `${status.progress}%`;
      els.progressLabel.textContent = `${status.progress}%`;

      if (status.status === 'done') {
        clearInterval(poll);
        showResult(status);
      } else if (status.status === 'error') {
        clearInterval(poll);
        els.serverStatus.textContent = 'Render Error';
        els.renderBtn.disabled = false;
        alert(status.error);
      }
    }, 800);
  } catch (err) {
    els.serverStatus.textContent = 'Error';
    els.renderBtn.disabled = false;
    alert(err.message);
  }
});

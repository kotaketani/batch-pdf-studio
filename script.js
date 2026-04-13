const MAX_FILES = 100;
const MAX_TOTAL_BYTES = 300 * 1024 * 1024;

const state = {
  files: [],
  converting: false,
};

const form = document.getElementById("upload-form");
const fileInput = document.getElementById("file-input");
const dropzone = document.getElementById("dropzone");
const fileList = document.getElementById("file-list");
const fileCount = document.getElementById("file-count");
const totalSize = document.getElementById("total-size");
const archiveNameInput = document.getElementById("archive-name");
const flattenCheckbox = document.getElementById("flatten-checkbox");
const clearButton = document.getElementById("clear-button");
const convertButton = document.getElementById("convert-button");
const progressBar = document.getElementById("progress-bar");
const progressLabel = document.getElementById("progress-label");
const summaryPanel = document.getElementById("summary-panel");
const resultList = document.getElementById("result-list");
const healthBadge = document.getElementById("health-badge");

function formatBytes(bytes) {
  if (!bytes) {
    return "0 MB";
  }

  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;

  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }

  return `${value.toFixed(value >= 100 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function updateProgress(percent, message) {
  progressBar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  progressLabel.textContent = message;
}

function renderFiles() {
  const totalBytes = state.files.reduce((sum, file) => sum + file.size, 0);
  fileCount.textContent = `${state.files.length} files`;
  totalSize.textContent = formatBytes(totalBytes);
  convertButton.disabled = state.files.length === 0 || state.converting;
  clearButton.disabled = state.files.length === 0 || state.converting;

  fileList.innerHTML = "";

  if (state.files.length === 0) {
    const empty = document.createElement("li");
    empty.className = "file-item";
    empty.innerHTML = "<span class='file-meta'>まだファイルは選択されていません。</span>";
    fileList.appendChild(empty);
    return;
  }

  state.files.forEach((file) => {
    const item = document.createElement("li");
    item.className = "file-item";

    const name = document.createElement("strong");
    name.className = "file-name";
    name.textContent = file.name;

    const meta = document.createElement("span");
    meta.className = "file-meta";
    meta.textContent = `${formatBytes(file.size)} / ${file.type || "unknown"}`;

    item.append(name, meta);
    fileList.appendChild(item);
  });
}

function renderResultItems(results) {
  resultList.innerHTML = "";

  results.forEach((result) => {
    const item = document.createElement("article");
    item.className = `result-item ${result.ok ? "is-success" : "is-error"}`;

    const title = document.createElement("strong");
    title.textContent = result.sourceName;

    const body = document.createElement("p");
    body.textContent = result.ok
      ? `PDF化完了: ${result.outputName}`
      : `失敗: ${result.error || "変換できませんでした"}`;

    item.append(title, body);
    resultList.appendChild(item);
  });
}

function showSummary(summary) {
  summaryPanel.hidden = false;
  summaryPanel.textContent =
    `${summary.total}件中 ${summary.success}件成功 / ${summary.failed}件失敗。` +
    (summary.downloadName ? ` ダウンロード名: ${summary.downloadName}` : "");
}

function sanitizeArchiveName(value) {
  const trimmed = value.trim().toLowerCase();
  const safe = trimmed.replace(/[^a-z0-9-_]+/g, "-").replace(/-{2,}/g, "-").replace(/^-|-$/g, "");
  return safe || "converted-pdfs";
}

function setFiles(nextFiles) {
  if (state.converting) {
    return;
  }

  const limitedFiles = Array.from(nextFiles).slice(0, MAX_FILES);
  const totalBytes = limitedFiles.reduce((sum, file) => sum + file.size, 0);

  if (nextFiles.length > MAX_FILES) {
    window.alert(`最大 ${MAX_FILES} ファイルまでです。先頭 ${MAX_FILES} 件だけを保持しました。`);
  }

  if (totalBytes > MAX_TOTAL_BYTES) {
    window.alert("合計サイズが 300MB を超えています。ファイルを減らしてください。");
    return;
  }

  state.files = limitedFiles;
  renderFiles();
}

async function checkHealth() {
  try {
    const response = await fetch("/api/health");
    const payload = await response.json();

    if (!response.ok || !payload.ready) {
      throw new Error(payload.message || "変換サーバーが未準備です。");
    }

    healthBadge.textContent = "変換サーバー準備完了";
    healthBadge.className = "status-badge is-ready";
  } catch (error) {
    healthBadge.textContent = "サーバー要確認";
    healthBadge.className = "status-badge is-error";
    updateProgress(0, error.message || "変換サーバーに接続できませんでした。");
  }
}

async function submitConversion(event) {
  event.preventDefault();

  if (state.files.length === 0 || state.converting) {
    return;
  }

  const formData = new FormData();
  state.files.forEach((file) => formData.append("files", file));
  formData.append("archiveName", sanitizeArchiveName(archiveNameInput.value));
  formData.append("flattenOutput", flattenCheckbox.checked ? "true" : "false");

  state.converting = true;
  renderFiles();
  summaryPanel.hidden = true;
  resultList.innerHTML = "";
  updateProgress(18, "ファイルをアップロードしています…");

  try {
    const response = await fetch("/api/convert", {
      method: "POST",
      body: formData,
    });

    updateProgress(72, "サーバーで変換結果をまとめています…");

    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || "変換に失敗しました。");
    }

    renderResultItems(payload.results);
    showSummary(payload.summary);
    updateProgress(100, "変換完了。ZIP をダウンロードできます。");

    if (payload.downloadUrl) {
      window.location.href = payload.downloadUrl;
    }
  } catch (error) {
    updateProgress(0, error.message || "変換に失敗しました。");
    resultList.innerHTML = "";

    const failed = document.createElement("article");
    failed.className = "result-item is-error";
    failed.innerHTML = `<strong>変換エラー</strong><p>${error.message || "リクエストを処理できませんでした。"}</p>`;
    resultList.appendChild(failed);
  } finally {
    state.converting = false;
    renderFiles();
  }
}

fileInput.addEventListener("change", (event) => {
  setFiles(event.target.files);
});

dropzone.addEventListener("dragover", (event) => {
  event.preventDefault();
  dropzone.classList.add("is-dragover");
});

dropzone.addEventListener("dragleave", () => {
  dropzone.classList.remove("is-dragover");
});

dropzone.addEventListener("drop", (event) => {
  event.preventDefault();
  dropzone.classList.remove("is-dragover");
  setFiles(event.dataTransfer.files);
});

clearButton.addEventListener("click", () => {
  fileInput.value = "";
  state.files = [];
  summaryPanel.hidden = true;
  resultList.innerHTML = "";
  updateProgress(0, "まだ変換は始まっていません。");
  renderFiles();
});

form.addEventListener("submit", submitConversion);

renderFiles();
checkHealth();

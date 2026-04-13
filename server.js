const express = require("express");
const multer = require("multer");
const archiver = require("archiver");
const mime = require("mime-types");
const fs = require("fs");
const fsp = require("fs/promises");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

const app = express();
const port = Number(process.env.PORT || 3000);

const MAX_FILES = 100;
const MAX_TOTAL_BYTES = 300 * 1024 * 1024;
const DOWNLOAD_TTL_MS = 15 * 60 * 1000;
const STATIC_ROOT = __dirname;
const DOWNLOAD_ROOT = path.join(__dirname, "downloads");

const officeExtensions = new Set([
  ".doc",
  ".docx",
  ".ppt",
  ".pptx",
  ".xls",
  ".xlsx",
  ".odt",
  ".ods",
  ".odp",
  ".rtf",
  ".txt",
  ".csv",
  ".tsv",
  ".html",
  ".htm",
  ".md",
]);

const imageExtensions = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".tif",
  ".tiff",
  ".bmp",
]);

const passthroughExtensions = new Set([".pdf"]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: MAX_FILES,
    fileSize: 50 * 1024 * 1024,
  },
});

const binaryCache = new Map();

app.use(express.static(STATIC_ROOT, { extensions: ["html"] }));
app.use("/downloads", express.static(DOWNLOAD_ROOT));

app.get("/api/health", async (_req, res) => {
  const [soffice, magick] = await Promise.all([
    canRunBinary("soffice", ["--version"]),
    canRunBinary("magick", ["-version"]),
  ]);

  const ready = soffice.ok;

  res.json({
    ready,
    binaries: {
      soffice,
      magick,
    },
    message: ready
      ? "LibreOffice is ready."
      : "LibreOffice (soffice) is required. Install it before starting the server.",
  });
});

app.post("/api/convert", upload.array("files", MAX_FILES), async (req, res) => {
  const files = req.files || [];

  if (files.length === 0) {
    res.status(400).json({ error: "ファイルが選択されていません。" });
    return;
  }

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (files.length > MAX_FILES) {
    res.status(400).json({ error: `最大 ${MAX_FILES} ファイルまでです。` });
    return;
  }

  if (totalBytes > MAX_TOTAL_BYTES) {
    res.status(400).json({ error: "合計サイズが 300MB を超えています。" });
    return;
  }

  const soffice = await canRunBinary("soffice", ["--version"]);
  if (!soffice.ok) {
    res.status(500).json({ error: "LibreOffice が見つからないため、変換を開始できません。" });
    return;
  }

  const magick = await canRunBinary("magick", ["-version"]);
  const jobId = crypto.randomUUID();
  const uploadDir = path.join(os.tmpdir(), `batch-pdf-${jobId}`, "input");
  const outputDir = path.join(os.tmpdir(), `batch-pdf-${jobId}`, "output");
  const archiveName = sanitizeArchiveName(req.body.archiveName || "converted-pdfs");
  const flattenOutput = req.body.flattenOutput !== "false";

  await fsp.mkdir(uploadDir, { recursive: true });
  await fsp.mkdir(outputDir, { recursive: true });
  await fsp.mkdir(DOWNLOAD_ROOT, { recursive: true });

  const results = [];
  const reservedNames = new Set();
  const reservedOutputNames = new Set();

  try {
    for (const [index, file] of files.entries()) {
      const inputName = reserveUniqueName(sanitizeFileName(file.originalname), reservedNames, index + 1);
      const inputPath = path.join(uploadDir, inputName);
      await fsp.writeFile(inputPath, file.buffer);

      const result = await convertSingleFile({
        inputName,
        inputPath,
        outputDir,
        flattenOutput,
        magickEnabled: magick.ok,
        sequence: index + 1,
        reservedOutputNames,
      });

      results.push(result);
    }

    const successfulResults = results.filter((item) => item.ok && item.filePath);
    let archiveFileName = null;

    if (successfulResults.length > 0) {
      archiveFileName = `${archiveName}-${jobId}.zip`;
      const archivePath = path.join(DOWNLOAD_ROOT, archiveFileName);
      await createArchive(archivePath, successfulResults);
      scheduleCleanup(archivePath);
    }

    const summary = {
      total: results.length,
      success: successfulResults.length,
      failed: results.filter((item) => !item.ok).length,
      downloadName: archiveFileName,
    };

    res.json({
      summary,
      results: results.map((item) => ({
        ok: item.ok,
        sourceName: item.sourceName,
        outputName: item.outputName,
        error: item.error,
      })),
      downloadUrl: archiveFileName ? `/downloads/${archiveFileName}` : null,
    });
  } catch (error) {
    res.status(500).json({
      error: error.message || "変換処理中にエラーが発生しました。",
      results,
    });
  } finally {
    await fsp.rm(path.join(os.tmpdir(), `batch-pdf-${jobId}`), { recursive: true, force: true });
  }
});

app.listen(port, () => {
  console.log(`Batch PDF Studio listening on http://localhost:${port}`);
});

async function convertSingleFile({
  inputName,
  inputPath,
  outputDir,
  flattenOutput,
  magickEnabled,
  sequence,
  reservedOutputNames,
}) {
  const ext = path.extname(inputName).toLowerCase();
  const baseName = path.basename(inputName, ext);
  const outputName = flattenOutput ? `${baseName}.pdf` : `${baseName}${ext}.pdf`;
  const safeOutputName = reserveUniqueName(outputName, reservedOutputNames, sequence);
  const outputPath = path.join(outputDir, safeOutputName);

  try {
    if (passthroughExtensions.has(ext)) {
      await fsp.copyFile(inputPath, outputPath);
      return successResult(inputName, safeOutputName, outputPath);
    }

    if (officeExtensions.has(ext)) {
      await runCommand("soffice", [
        "--headless",
        "--convert-to",
        "pdf",
        "--outdir",
        outputDir,
        inputPath,
      ]);

      const generatedPath = path.join(outputDir, `${baseName}.pdf`);
      await ensureFileExists(generatedPath, `LibreOffice が ${inputName} を PDF 出力しませんでした。`);
      if (generatedPath !== outputPath) {
        await fsp.rename(generatedPath, outputPath);
      }
      return successResult(inputName, safeOutputName, outputPath);
    }

    if (imageExtensions.has(ext)) {
      if (!magickEnabled) {
        throw new Error(`画像変換には ImageMagick が必要です: ${inputName}`);
      }

      await runCommand("magick", [inputPath, outputPath]);
      await ensureFileExists(outputPath, `ImageMagick が ${inputName} を PDF 出力しませんでした。`);
      return successResult(inputName, safeOutputName, outputPath);
    }

    throw new Error(`未対応形式です: ${ext || "拡張子なし"}`);
  } catch (error) {
    return {
      ok: false,
      sourceName: inputName,
      outputName: safeOutputName,
      error: error.message || "変換できませんでした。",
    };
  }
}

async function createArchive(archivePath, results) {
  await new Promise((resolve, reject) => {
    const output = fs.createWriteStream(archivePath);
    const archive = archiver("zip", { zlib: { level: 9 } });

    output.on("close", resolve);
    output.on("error", reject);
    archive.on("error", reject);

    archive.pipe(output);

    for (const result of results) {
      if (!result.ok || !result.filePath) {
        continue;
      }

      archive.file(result.filePath, { name: result.outputName });
    }

    archive.finalize();
  });
}

async function canRunBinary(command, args) {
  const cacheKey = `${command}:${args.join(" ")}`;
  if (binaryCache.has(cacheKey)) {
    return binaryCache.get(cacheKey);
  }

  const result = await new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "ignore" });

    child.on("error", (error) => {
      resolve({ ok: false, error: error.message });
    });

    child.on("close", (code) => {
      resolve({ ok: code === 0 });
    });
  });

  binaryCache.set(cacheKey, result);
  return result;
}

async function runCommand(command, args) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args);
    let stderr = "";

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", reject);

    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(stderr.trim() || `${command} exited with code ${code}`));
    });
  });
}

async function ensureFileExists(filePath, message) {
  try {
    await fsp.access(filePath, fs.constants.F_OK);
  } catch {
    throw new Error(message);
  }
}

function sanitizeFileName(fileName) {
  const extension = path.extname(fileName);
  const base = path.basename(fileName, extension);
  const safeBase = base
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "");
  const safeExt = extension.toLowerCase().replace(/[^a-z0-9.]/g, "");

  return `${safeBase || "document"}${safeExt}`;
}

function sanitizeArchiveName(value) {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "") || "converted-pdfs";
}

function reserveUniqueName(fileName, reservedNames, sequence) {
  const extension = path.extname(fileName);
  const base = path.basename(fileName, extension);
  let candidate = fileName;
  let suffix = 1;

  while (reservedNames.has(candidate)) {
    candidate = `${base}-${sequence || suffix}${extension}`;
    suffix += 1;
  }

  reservedNames.add(candidate);
  return candidate;
}

function successResult(sourceName, outputName, filePath) {
  return {
    ok: true,
    sourceName,
    outputName,
    filePath,
    mimeType: mime.lookup(outputName) || "application/pdf",
  };
}

function scheduleCleanup(filePath) {
  setTimeout(() => {
    fsp.rm(filePath, { force: true }).catch(() => {});
  }, DOWNLOAD_TTL_MS).unref();
}

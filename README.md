# Batch PDF Studio

Word / PowerPoint / Excel / ODF / テキスト / 一部画像をまとめて PDF 化し、ZIP で返す Web アプリです。  
フロントはそのまま GitHub に置けますが、実際の変換にはサーバー実行環境が必要です。

## できること

- 最大100ファイルを一括アップロード
- `doc/docx`, `ppt/pptx`, `xls/xlsx`, `odt/ods/odp`, `rtf/txt/csv/html/md` を PDF 化
- 画像 (`png/jpg/jpeg/webp/tif/tiff/bmp`) は ImageMagick があれば PDF 化
- 既存の PDF はそのまま ZIP に同梱
- 変換結果を ZIP で一括ダウンロード
- `/api/health` で変換環境の準備状態を確認

## 技術構成

- フロントエンド: HTML / CSS / Vanilla JavaScript
- バックエンド: Node.js + Express
- 変換エンジン:
  - LibreOffice (`soffice --headless --convert-to pdf`)
  - ImageMagick (`magick`) for image inputs
- 圧縮: ZIP アーカイブ

## ローカル起動

### 1. 依存パッケージを入れる

```bash
npm install
```

### 2. 変換ツールを入れる

macOS:

```bash
brew install libreoffice imagemagick
```

Ubuntu:

```bash
sudo apt-get update
sudo apt-get install -y libreoffice imagemagick
```

### 3. 起動する

```bash
npm start
```

開発用:

```bash
npm run dev
```

起動後は [http://localhost:3000](http://localhost:3000) を開いてください。

## GitHub に置くときの考え方

このリポジトリ自体は GitHub に push できますが、`GitHub Pages` 単体では PDF 変換は動きません。  
理由は、Office ファイルの PDF 変換にサーバー側コマンド実行が必要だからです。

おすすめ構成:

1. このリポジトリを GitHub に push
2. Render / Railway / Fly.io / VPS など、Node.js を動かせる環境へ接続
3. サーバー側に `LibreOffice` と `ImageMagick` を入れる
4. その環境で `npm install && npm start`

## Docker で動かす

```bash
docker build -t batch-pdf-studio .
docker run --rm -p 3000:3000 batch-pdf-studio
```

## ディレクトリ構成

```text
.
├── index.html
├── style.css
├── script.js
├── server.js
├── package.json
└── README.md
```

## 対応形式

### LibreOfficeで処理

- `.doc`, `.docx`
- `.ppt`, `.pptx`
- `.xls`, `.xlsx`
- `.odt`, `.ods`, `.odp`
- `.rtf`, `.txt`, `.csv`, `.tsv`
- `.html`, `.htm`, `.md`

### ImageMagickで処理

- `.png`, `.jpg`, `.jpeg`, `.webp`
- `.tif`, `.tiff`, `.bmp`

### そのまま同梱

- `.pdf`

## 制限

- 1リクエストあたり最大100ファイル
- 合計300MBまで
- 画像変換は `magick` コマンドがある場合のみ有効
- パスワード付きOfficeファイルや特殊マクロ付きファイルは変換失敗する場合があります

## API

### `GET /api/health`

変換サーバーの準備状態を返します。

### `POST /api/convert`

`multipart/form-data` で `files` を複数送ると、変換結果を JSON で返します。

主な返却値:

- `results`: 各ファイルの成功/失敗
- `summary`: 成功件数と失敗件数
- `downloadUrl`: ZIP ダウンロード URL

## 今回の前提

「なんでも」を完全に保証するのは現実的ではないので、この実装では「業務でよくある文書形式を100件単位でまとめて処理する」ことに寄せています。  
必要なら次の拡張も追加できます。

- 非同期ジョブキュー
- S3 保存
- ユーザー認証
- 変換履歴
- OCR 付き画像PDF化
- パスワード付きZIP出力

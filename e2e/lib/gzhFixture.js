"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const AdmZip = require("adm-zip");

// 只使用合成素材，测试文档不含作者信息、外部链接或个人文件。
function createGzhFixture(dir, articleTitle = "MM-E2E-公众号导入验证") {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${articleTitle}.docx`);
  const cover = path.join(dir, `${articleTitle}-cover.png`);
  const zip = new AdmZip();
  zip.addFile("[Content_Types].xml", Buffer.from(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  </Types>`));
  zip.addFile("_rels/.rels", Buffer.from(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  </Relationships>`));
  zip.addFile("word/document.xml", Buffer.from(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body>
      <w:p><w:r><w:t>这是 MatrixMedia 的公众号 Word 导入测试。</w:t></w:r></w:p>
      <w:p><w:r><w:t>本段用于核对正文分段、标题和封面，仅保存为草稿。</w:t></w:r></w:p>
    </w:body>
  </w:document>`));
  zip.writeZip(file);

  // 生成一张可同时裁成横版和方形的双色 PNG。
  function chunk(kind, contents) {
    const data = Buffer.concat([Buffer.from(kind), contents]);
    const result = Buffer.alloc(data.length + 8);
    result.writeUInt32BE(contents.length);
    data.copy(result, 4);
    result.writeUInt32BE(zlib.crc32(data), result.length - 4);
    return result;
  }
  const header = Buffer.alloc(13);
  const width = 1200, height = 510;
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const circle = (x - width / 2) ** 2 + (y - height / 2) ** 2 < 150 ** 2;
      pixels.writeUIntBE(circle ? 0xffcc70 : 0x126b60, y * (width * 3 + 1) + 1 + 3 * x, 3);
    }
  }
  fs.writeFileSync(cover, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]));
  return { file, cover, articleTitle };
}

module.exports = { createGzhFixture };

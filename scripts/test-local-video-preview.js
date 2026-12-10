"use strict";

require("@babel/register")({ plugins: ["@babel/plugin-transform-modules-commonjs"] });

const assert = require("assert").strict;
const path = require("path");
const { fileURLToPath } = require("url");
const { getLocalVideoUrl, getVideoThumbnail } = require("../src/renderer/utils/localVideoPreview");

async function main() {
  const file = path.resolve("测试 视频", "3 #100%.mp4");
  assert.equal(getLocalVideoUrl(""), "");
  assert.equal(fileURLToPath(getLocalVideoUrl(file)), file);

  const thumbnail = "data:image/png;base64,dGh1bWI=";
  const image = { isEmpty: () => false, toDataURL: () => thumbnail };
  const provider = {
    async createThumbnailFromPath(filePath) {
      assert.equal(filePath, file);
      return image;
    },
  };
  assert.equal(await getVideoThumbnail(file, provider), thumbnail);
  assert.equal(await getVideoThumbnail(file, {}), "");
  assert.equal(await getVideoThumbnail(file, {
    createThumbnailFromPath: async () => ({ isEmpty: () => true }),
  }), "");
  assert.equal(await getVideoThumbnail(file, {
    createThumbnailFromPath: async () => { throw new Error("文件已移动"); },
  }), "");
  console.log("test-local-video-preview passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

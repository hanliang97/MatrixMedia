"use strict";

require("@babel/register")({ plugins: ["@babel/plugin-transform-modules-commonjs"] });
const assert = require("assert").strict;
const fs = require("fs");
const os = require("os");
const path = require("path");
const loadMethods = require("./fixtures/republish-methods.cjs");
const { pathToFileURL } = require("url");
const { resolveRepublishVideo } = require("../src/main/services/republishVideoPath");

async function main() {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "mm-republish-"));
  try {
    const name = "中文 视频 #100%.mp4";
    const file = path.join(dir, name);
    const missing = path.join(dir, "原位置", name);
    fs.writeFileSync(file, "fixture");
    const publish = loadMethods("components/LocalVideoPublish.vue", [
      "setLocalVideo", "chooseCoverImage", "chooseHorizontalCoverImage", "chooseBatchDir",
    ], {
      resolvePath: path.resolve, nativeImage: {}, getVideoThumbnail: async p => p,
      ipcRenderer: { invoke: async channel => channel === "dialog:openBatchDir" ? "." : "封面.png" },
    });
    const state = { thumbnailRequest: 0, form: {} };
    process.chdir(dir);
    await publish.setLocalVideo.call(state, name);
    await publish.chooseCoverImage.call(state);
    await publish.chooseHorizontalCoverImage.call(state);
    await publish.chooseBatchDir.call(state);
    assert.equal(state.dirPath, dir);
    assert.equal(state.localFilePath, file);
    assert.equal(state.thumbnailUrl, file);
    assert.equal(state.form.coverPath, path.join(dir, "封面.png"));
    assert.equal(state.form.horizontalCoverPath, state.form.coverPath);
    assert.equal((await resolveRepublishVideo([name])).filePath, file);
    const other = path.join(dir, "其他.mp4");
    fs.writeFileSync(other, "other");
    assert.equal((await resolveRepublishVideo([name, other])).filePath, other);

    process.chdir(cwd);
    assert.equal((await resolveRepublishVideo([state.localFilePath])).filePath, file);
    assert.equal((await resolveRepublishVideo([pathToFileURL(file).href])).filePath, file);
    assert.deepEqual(await resolveRepublishVideo([missing, dir]), { filePath: "", missingPath: missing });
    assert.deepEqual(await resolveRepublishVideo(["", null, "https://example.com/v.mp4"]),
      { filePath: "", missingPath: "" });

    let opened, prompt, info;
    const manager = loadMethods("views/videoManager/index.vue", [
      "handleRepublish", "republishVideo", "confirmRepublishFile", "getFileName",
    ], {
      ipcRenderer: { invoke(channel, paths) {
        if (channel === "dialog:openVideoFile") return other;
        assert.equal(channel, "publish:resolveRepublishVideo");
        return resolveRepublishVideo(paths);
      } },
      normalizeVideoRecordMetadata: () => ({}), recordAccountKeyOf: () => "test",
    });
    const view = {
      ...manager,
      isPublishFailed: () => true,
      $message: { info(message) { info = message; } },
      $confirm: async message => {
        prompt = message;
        throw "cancel"; // 沿用原视频
      },
      $refs: { localPublishRef: { openRepublish(payload) { opened = payload; return true; } } },
    };
    await manager.handleRepublish.call(view, {
      textType: "local", showAlltype: [{ filePath: missing }, { filePath: file }],
    });
    assert.ok(prompt.includes(name));
    assert.ok(!prompt.includes(dir));
    assert.equal(opened.filePath, file);
    assert.equal(info, undefined);
    await manager.handleRepublish.call(view, {
      textType: "local", showAlltype: [{ filePath: missing }],
    });
    assert.ok(info.includes(name));
    assert.ok(!info.includes(dir));
    assert.equal(opened.filePath, other);
    await publish.setLocalVideo.call(state, "");
    assert.equal(state.localFilePath, "");
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log("test-video-republish-path passed");
}

main().catch(error => { console.error(error); process.exitCode = 1; });

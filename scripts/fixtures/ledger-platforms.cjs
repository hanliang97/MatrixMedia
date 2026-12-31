"use strict";

// 仅供 test-ledger-ui --platforms 使用。模拟分区的 HTTPS 请求全部由本地接管。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { BrowserWindow } = require("electron");
const videoId = "9007199254740993";
const videoDetail = "https://pugc.yueduwuxian.com/fqvideo/home/video-data?videoId=" + videoId;
const channelsId = "Video/Example+ID_1=";
const channelsList = "https://channels.weixin.qq.com/platform/post/list";
const channelsLink = "https://weixin.qq.com/sph/Example09";
const rows = [
  ["公众号", "图文周刊", "WX", 3, 53, 4],
  ["番茄视频", "镜头日记", "FQ", 1, 21, 0],
  ["知乎", "材料观察", "D", 1, 85, 3],
  ["掘金", "开发手记", "JJ", 1, 19, 1],
  ["视频号", "城市散步", "SPH", 2, 22, 2],
];

function roster(profile) {
  const file = path.join(profile.paths.documents, "MatrixMedia/data/account/2026-12-16.json");
  fs.writeFileSync(file, JSON.stringify(rows.map(([pt, accountName, accountKey]) => ({
    pt, accountName, accountKey, group: "工作室", phone: "工作室-" + accountName,
  }))));
}

function intercept(session, buildAccountPartition) {
  const video = "/api/novel/origin/pugc_video/";
  const data = {
    "/cgi-bin/mmfinderassistant-bin/statistic/fans_trend": { errCode: 0, data: { total: [12] } },
    "/micro/content/cgi-bin/mmfinderassistant-bin/post/post_list": { errCode: 0, data: {
      totalCount: 2, continueFlag: false,
      list: [channelsId, "9007199254740994"].map((exportId, index) => ({
        exportId, desc: { description: "沿江漫步" }, createTime: 1796101200 - index * 60,
        readCount: 11, commentCount: 1,
      })),
    } },
    [video + "user/fan_data/query/v1/"]: { code: 0, user_fan_data: {
      statistics: { total_fan_count_statistics: { total_fan_count: "12" } } } },
    [video + "video/list/v1/"]: { code: 0, pagination_result: { has_more: false }, video_list: [
      { id: videoId, name: "海边日落", create_time: "1796101200", audit_result: { status: "Pass" },
        statistics: { play_count: "21", like_count: "0", comment_count: "0" } },
    ] },
    "/api/v4/creators/analysis/aggregation/tab/follow": { follow: { total: 12 } },
    "/api/v4/creators/creations/v2/article": { paging: { totals: 1, is_end: true },
      data: [{ id: "3456", title: "陶瓷的强度", created: 1796101200, read_count: 85, comment_count: 3 }] },
    "/user_api/v1/user/get_info_pack": { err_no: 0, data: { user_counter: { follower_count: 12 } } },
    "/content_api/v1/article/list_by_user": { err_no: 0, count: 1,
      data: [{ article_id: "4567", article_info: { title: "前端日志", ctime: "1796101200", view_count: 19, comment_count: 1 } }] },
  };
  const pages = {
    "/fqvideo/home/fan-analysis": [video + "user/fan_data/query/v1/"],
    "/fqvideo/home/video-list": [video + "video/list/v1/"],
    "/creator/followers": ["/api/v4/creators/analysis/aggregation/tab/follow"],
    "/creator/manage/creation/article": ["/api/v4/creators/creations/v2/article"],
    "/creator/content/article/essays": ["/user_api/v1/user/get_info_pack", "/content_api/v1/article/list_by_user"],
  };
  // 微信的数字与悬浮提示分开渲染。一批可以有多篇，已删除批次也占发表记录总数。
  const indicator = (icon, value, text) => `<div class="weui-desktop-tooltip__wrp">
    <div class="weui-desktop-mass-media__data appmsg-${icon}">
      <span class="weui-desktop-mass-media__data__inner">${value}</span></div>
    <span class="weui-desktop-tooltip" hidden>${text}</span></div>`;
  const article = (id, play, comment) => `<div class="weui-desktop-mass-appmsg__bd_container">
    <div><a class="weui-desktop-mass-appmsg__title" href="/s/${id.repeat(22)}?private=hidden"><span>同名文章</span></a></div>
    <div class="weui-desktop-mass-media__data-list">
      ${indicator("view", play, "阅读人数")}${indicator("like", 0, "点赞人数")}${indicator("share", 2, "分享人数")}
      ${indicator("haokan", 11, "推荐人数")}${indicator("comment", "<span>" + comment + "</span>", "留言条数")}
      ${indicator("underline", 15, "划线人数")}</div></div>`;
  const card = (body, state = "已发表") => `<div class="weui-desktop-mass__content">
    <div class="weui-desktop-mass__status">${state}</div><em class="weui-desktop-mass__time">12月01日</em>
    <div class="weui-desktop-mass-appmsg">${body}</div></div>`;
  const batch = (ids, time) => ({ publish_info: JSON.stringify({ appmsg_info: ids.map(id => ({
    content_url: "https://mp.weixin.qq.com/s/" + id.repeat(22), line_info: { send_time: time },
  })) }).replace(/"/g, "&quot;") });
  const initial = { total_count: 3, publish_count: 3, publish_list: [
    batch(["a", "b"], 1796101200), batch(["c"], 1796101100), batch(["d"], 1796101000),
  ] };
  const history = `<script>var publish_page = ${JSON.stringify(initial)};</script>
    <section class="publish_record_history">${card(article("a", 31, 0) + article("b", 12, 1))}
    ${card(article("c", 10, 3), "已群发")}${card(article("d", 100, 2), "已删除")}</section>`;
  for (const [pt, , key] of rows) {
    const partition = session.fromPartition(buildAccountPartition(key, pt));
    let channelsOpened = false;
    partition.webRequest.onBeforeRequest({ urls: ["http://*/*"] }, (_, done) => done({ cancel: true }));
    assert.ok(partition.protocol.interceptStringProtocol("https", (request, done) => {
      const route = new URL(request.url).pathname;
      const html = body => done({ mimeType: "text/html", data: '<meta charset="utf-8"><body>' + body });
      if (pt === "视频号" && route.endsWith("/post/get_object_short_link")) {
        const { exportId } = JSON.parse(request.uploadData[0].bytes.toString("utf8"));
        const result = exportId === channelsId ? { errCode: 1 } : { errCode: 0, data: { shortUrl: channelsLink } };
        return done({ mimeType: "application/json", data: JSON.stringify(result) });
      }
      if (pt === "视频号" && route === "/platform") return html("<main>视频号助手</main>");
      if (pt === "视频号" && route === "/login.html") return html("<main>扫码登录</main>");
      if (pt === "视频号" && request.url === channelsList) {
        if (channelsOpened) return html('<script>setTimeout(() => location.replace("/login.html"), 350)</script>');
        channelsOpened = true;
        return html(`<wujie-app class="wujie_iframe"></wujie-app><script>
          const root = document.querySelector("wujie-app").attachShadow({mode:"open"});
          root.innerHTML = '<div class="post-feed-item" data-export-id="9007199254740994"><span class="post-title">沿江漫步</span><button class="post-cover">另一条</button></div>' +
            '<div class="post-feed-item" data-export-id="${channelsId}"><span class="post-title">沿江漫步</span><button class="post-cover">目标</button></div>';
          root.addEventListener("click", e => document.title = e.target.innerText === "目标" ? "正在播放" : "播放错误");
        </script>`);
      }
      if (pt === "番茄视频" && request.url === videoDetail) {
        return html(`<div class="video-basic-info">
          <div class="video-basic-info-meta-id"><span>视频ID：${videoId}</span></div>
          <button class="video-basic-info-cover-player" onclick="document.title='正在播放'">封面</button>
        </div>`);
      }
      if (pt === "公众号") {
        if (route === "/") return html(`<script>history.replaceState(null, "", "/cgi-bin/home")</script>
          <div>昨日新增<span>36</span></div>
          <div class="weui-desktop-user_num">总用户数<div class="weui-desktop-user_sum"><span>12</span></div></div>
          <a href="/cgi-bin/appmsgpublish?begin=0&count=10&private=hidden">发表记录</a>`);
        if (route === "/cgi-bin/appmsgpublish") return html(history);
      }
      if (pages[route]) return html("<script>" + pages[route].map(api => "fetch('" + api + "');").join("") + "</script>");
      if (data[route]) return done({ mimeType: "application/json", data: JSON.stringify(data[route]) });
      done({ error: -3 });
    }));
  }
}

async function exercise({ js, click, wait, shot, ledgerRows, output }) {
  await wait("document.querySelectorAll('.ledger .sync-row').length === " + rows.length);
  for (const [index, [pt, , , workCount, plays, comments]] of rows.entries()) {
    const selector = ".ledger tbody tr:nth-child(" + (index + 1) + ")";
    await click(selector + " .sync-row");
    await wait("document.querySelector('" + selector + " .badge.ok')?.innerText === '成功'");
    const row = (await ledgerRows({}))[index];
    assert.deepEqual([row.platform, row.fans, row.workCount, row.plays, row.comments], [pt, 12, workCount, plays, comments]);
    assert.equal(row.paginationComplete, true);
    await click(selector + " .name");
    await wait("document.querySelectorAll('.ledger .works tbody tr').length === " + workCount);
    if (pt === "公众号") {
      const works = await ledgerRows({}, { accountId: row.accountId });
      assert.deepEqual(works.map(w => [w.play, w.comment]), [[31, 0], [12, 1], [10, 3]]);
      assert.deepEqual(works.map(w => w.publishTime), [1796101200000, 1796101200000, 1796101100000]);
      assert.ok(works.every(w => w.like === 0 && w.share === 2 && w.favorite === null));
      await click(".ledger .export-ledger");
      const csv = fs.readFileSync(output("export1.csv"), "utf8");
      assert.equal(csv.match(/同名文章/g)?.length, 3);
      assert.doesNotMatch(csv, /private|hidden|appmsgpublish/);
      await shot("wechat-works");
    } else if (pt === "番茄视频" || pt === "视频号") {
      const channels = pt === "视频号";
      const target = channels ? channelsList : videoDetail;
      const [work, shared] = await ledgerRows({}, { accountId: row.accountId });
      assert.deepEqual([work.url, work.workId, work.urlKind], [target, channels ? channelsId : videoId, "creator"]);
      assert.equal(await js("document.querySelector('.works .url button').innerText.trim()"), "打开");
      assert.ok(await js("!!document.querySelector('.works .url button .el-icon-top-right')"));
      assert.equal(await js("document.querySelector('.works .url button').title"),
        channels ? "暂未获取视频号分享链接，点击打开视频号助手" : "番茄无公开链接只能账号后台播放");
      if (channels) {
        assert.equal(shared.url, channelsLink);
        assert.equal(shared.urlKind, undefined);
        assert.match(await js("document.querySelector('.works tbody tr:nth-child(2) .url button').title"), /微信扫码观看/);
      }
      await shot(channels ? "channels-work" : "fanqie-work");
      await click(".works .url button");
      const player = () => BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === target);
      for (let i = 0; i < 50 && player()?.webContents.getTitle() !== "正在播放"; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(player()?.webContents.getTitle(), "正在播放", "必须进入本账号的指定作品并触发播放");
      player().destroy();
      if (channels) {
        await click(".works .url button");
        await wait("document.body.innerText.includes('未能自动播放')");
        const login = BrowserWindow.getAllWindows().find(win =>
          win.webContents.getURL() === "https://channels.weixin.qq.com/login.html");
        assert.ok(login, "跳转后要保留扫码窗口");
        login.destroy();
      }
      await click(".ledger .export-ledger");
      const csv = fs.readFileSync(output(channels ? "export3.csv" : "export2.csv"), "utf8");
      assert.ok(csv.includes(target));
      if (channels) assert.ok(csv.includes(channelsLink));
      assert.doesNotMatch(csv, /publisherId|play_info|private|hidden/);
    }
    await click(".ledger .back");
    await wait("document.querySelectorAll('.ledger .sync-row').length === " + rows.length);
    console.log("✓", pt, "界面同步、快照与明细");
  }
  assert.deepEqual(await js("Array.from(document.querySelectorAll('.metric strong'),x=>x.innerText)"), ["5","5","200","10"]);
  await shot("platforms");
}

module.exports = { roster, intercept, exercise };

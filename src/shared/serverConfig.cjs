"use strict";

// 主进程、渲染进程与内置 HTTP 服务共用回环地址。
const HTTP_PORT = Number(process.env.userConfig?.BuiltInServerPort || 30088);
const HTTP_ORIGIN = "http://127.0.0.1:" + HTTP_PORT;

module.exports = { HTTP_PORT, HTTP_ORIGIN };

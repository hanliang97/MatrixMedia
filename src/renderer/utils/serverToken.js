/**
 * 内置服务访问令牌。
 *
 * 打包后渲染进程以 file:// 加载，fetch 不携带 Origin，必须带上
 * 主进程签发的随机令牌（X-Matrix-Token）才能通过 /changeData 守卫。
 * 开发模式同样需要当前主进程的令牌，空令牌无法访问业务接口。
 * 令牌只在内存缓存，失败降级为空字符串，不阻塞请求流程。
 */
let cachedToken = null;
let pending = null;

export function getServerToken() {
  if (cachedToken !== null) return Promise.resolve(cachedToken);
  if (!pending) {
    pending = new Promise((resolve) => {
      try {
        const { ipcRenderer } = require("electron");
        ipcRenderer
          .invoke("matrix:server-token")
          .then((token) => {
            cachedToken = String(token || "");
            resolve(cachedToken);
          })
          .catch(() => {
            cachedToken = "";
            resolve("");
          });
      } catch (e) {
        cachedToken = "";
        resolve("");
      }
    });
  }
  return pending;
}

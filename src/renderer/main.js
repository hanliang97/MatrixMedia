import Vue from "vue";
import { ipcRenderer } from "electron";
import { createPinia, PiniaVuePlugin } from "pinia";
import Router from "vue-router";

import App from "./App";
import router from "./router";
import { usePermission } from "./permission";
// 引用element
import ElementUI from "element-ui";
import "element-ui/lib/theme-chalk/index.css";
// 日志
import "./error";
import "./icons";
import "@/styles/index.scss";
import "@/styles/dark-mode.scss";
// 设计 token（双主题变量）与 element-ui 深色覆盖层，需在 element 样式之后引入
import "@/styles/tokens.css";
import "@/styles/element-dark-overrides.css";
import "windi.css";

import { initTheme } from "@/utils/theme";
import { useActivityStore } from "@/store/activity";

const pinia = createPinia();

if (!process.env.IS_WEB) {
  ipcRenderer.invoke("IsUseSysTitle").then((res) => {
    if (!res) {
      require("@/styles/custom-title.scss");
    }
  });
}

ipcRenderer.invoke("statr-server").then((res) => {
  if (!res) {
    console.log("重启服务器");
  }
});

Vue.use(PiniaVuePlugin); // 确保pinia在最先挂载
Vue.use(Router);

usePermission(); // 放在后面，确保加载顺序

Vue.use(ElementUI);

if (!process.env.IS_WEB) {
  ipcRenderer.on("app-quit-toast", () => {
    Vue.prototype.$message.warning("退出会停止正在发布的视频");
  });
}

Vue.config.productionTip = false;

// 外观主题：应用 localStorage 偏好并监听系统主题切换（首屏 data-theme 已由 index.ejs 内联脚本写入）
initTheme();

new Vue({
  components: { App },
  router,
  pinia,
  template: "<App/>",
  created() {
    // 活动中心：订阅主进程发布任务事件（幂等）
    useActivityStore().bindIpc();
  },
}).$mount("#app");

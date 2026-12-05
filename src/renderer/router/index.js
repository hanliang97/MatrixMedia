import Router from "vue-router";
import Layout from "@/layout";
export const constantRouterMap = [
  {
    path: "/",
    redirect: "/data-stats",
    hidden: true,
  },
  {
    path: "/data-stats",
    component: Layout,
    meta: {
      navModule: "dataStats",
      title: "所有账号",
      sidebarLeaf: true,
      affix: true,
    },
    children: [
      {
        path: "",
        name: "账号数据",
        component: () => import("@/views/dataStats/index"),
        meta: { title: "所有账号" },
      },
    ],
  },
  {
    path: "/project-detail",
    component: Layout,
    redirect: "/project-detail",
    hidden: true,
    children: [
      {
        path: "",
        name: "项目详情",
        component: () => import("@/views/projectDetail/index"),
        meta: { noSlide: true, title: "项目详情" },
      },
    ],
  },
  {
    path: "/video-manager",
    component: Layout,
    redirect: "/video-manager",
    hidden: true,
    children: [
      {
        path: "/video-manager",
        name: "视频管理",
        component: () => import("@/views/videoManager/index"),
        meta: { noSlide: true, title: "视频管理" },
      },
    ],
  },
  {
    // 刷新（F5）落到未知路由时默认回项目详情，不给 404 页
    path: "*",
    redirect: "/project-detail",
    hidden: true,
  },
];

const createRouter = () =>
  new Router({
    scrollBehavior: () => ({ y: 0 }),
    routes: constantRouterMap,
  });

export function resetRouter() {
  const newRouter = createRouter();
  router.matcher = newRouter.matcher;
}
const router = createRouter();

export default router;

import { CREATOR_DASHBOARDS } from "../../shared/accountBackend.js";

// 这个是发布视频的配置，获取状态的配置在getLoginInfo.js中
/**
 * index: 登录地址
 * dashboard: 创作中心首页
 * upload: 上传视频地址
 * useragent: 用户代理
 * listIndex: 列表页地址
 */
export default {
  抖音: {
    dashboard: CREATOR_DASHBOARDS.抖音,
    index: "https://creator.douyin.com/creator-micro/home",
    upload: "https://creator.douyin.com/creator-micro/content/post/video?enter_from=publish_page",
    useragent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    listIndex: "https://creator.douyin.com/creator-micro/content/manage",
  },
  视频号: {
    dashboard: CREATOR_DASHBOARDS.视频号,
    index: "https://channels.weixin.qq.com/platform",
    upload: "https://channels.weixin.qq.com/platform/post/create",
    useragent: "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/86.0.4240.198 Safari/537.36 MicroMessenger/7.0.20.1781(0x6700143B) NetType/WIFI MiniProgramEnv/Windows WindowsWechat/WMPF",
    listIndex: "https://channels.weixin.qq.com/platform/post/list",
  },
  哔哩哔哩: {
    dashboard: CREATOR_DASHBOARDS.哔哩哔哩,
    index: "https://member.bilibili.com/platform/home",
    upload: "https://member.bilibili.com/platform/upload/video/frame/",
    useragent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    listIndex: "https://member.bilibili.com/platform/upload-manager/article",
  },
  百家号: {
    dashboard: CREATOR_DASHBOARDS.百家号,
    index: "https://baijiahao.baidu.com/builder/rc/home",
    upload: "https://baijiahao.baidu.com/builder/rc/edit?type=videoV2&is_from_cms=1",
    articleUpload: "https://baijiahao.baidu.com/builder/rc/edit?type=news",
    useragent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    listIndex: "https://baijiahao.baidu.com/builder/rc/content?currentPage=1&pageSize=10&search=&type=&collection=&clearBeforeFetch=false",
  },
  头条: {
    dashboard: CREATOR_DASHBOARDS.头条,
    index: "https://mp.toutiao.com/profile_v4/index",
    articleUpload: "https://mp.toutiao.com/profile_v4/graphic/publish",
    upload: "https://mp.toutiao.com/profile_v4/xigua/upload-video",
    useragent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    listIndex: "https://mp.toutiao.com/profile_v4/manage/content/all",
  },
  快手: {
    dashboard: CREATOR_DASHBOARDS.快手,
    index: "https://cp.kuaishou.com/profile",
    upload: "https://cp.kuaishou.com/article/publish/video?tabType=1",
    useragent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    listIndex: "https://cp.kuaishou.com/article/manage/video",
  },
  小红书: {
    dashboard: CREATOR_DASHBOARDS.小红书,
    index: "https://creator.xiaohongshu.com/new/home",
    
    upload: "https://creator.xiaohongshu.com/publish/publish?from=menu&target=video",
    useragent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    listIndex: "https://creator.xiaohongshu.com/new/note-manager",
  },
  公众号: {
    dashboard: CREATOR_DASHBOARDS.公众号,
    index: "https://mp.weixin.qq.com/",
    articleUpload: "https://mp.weixin.qq.com/",
    useragent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    listIndex: "https://mp.weixin.qq.com/",
  },
  知乎: {
    dashboard: CREATOR_DASHBOARDS.知乎,
    index: "https://www.zhihu.com/signin",
    articleUpload: "https://zhuanlan.zhihu.com/write",
    useragent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    listIndex: "https://www.zhihu.com/creator/manage/creation/article",
  },
  掘金: {
    dashboard: CREATOR_DASHBOARDS.掘金,
    index: "https://juejin.cn/login",
    upload: "https://juejin.cn/editor/drafts/new",
    useragent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    listIndex: "https://juejin.cn/creator/content/article/essays?status=published",
  },
  番茄视频: {
    dashboard: CREATOR_DASHBOARDS.番茄视频,
    index: "https://pugc.yueduwuxian.com/fqvideo/login",
    upload: "https://pugc.yueduwuxian.com/fqvideo/home/publish-video",
    useragent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    listIndex: "https://pugc.yueduwuxian.com/fqvideo/home/video-list",
  },

};

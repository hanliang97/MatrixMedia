export function resolveRouteModuleKey(route) {
  const path = route && typeof route.path === "string" ? route.path : "";

  if (path === "/data-stats" || path.startsWith("/data-stats/")) {
    return "dataStats";
  }
  if (path === "/accountManager" || path.startsWith("/accountManager/")) {
    return "accountManager";
  }

  return (route && route.redirect) || (route && route.meta && route.meta.navModule);
}

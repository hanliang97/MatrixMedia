"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { parseSync } = require("@babel/core");

// 直接运行 Vue 组件的方法，替换文件选择框和缩略图服务。
function loadMethods(relative, names, globals) {
  const vue = fs.readFileSync(path.join(__dirname, "../../src/renderer", relative), "utf8");
  const source = vue.match(/<script>([\s\S]*?)<\/script>/)[1];
  const ast = parseSync(source, { configFile: false, babelrc: false, sourceType: "module" });
  const component = ast.program.body.find(n => n.type === "ExportDefaultDeclaration").declaration;
  const methods = component.properties.find(n => n.key.name === "methods").value;
  const selected = methods.properties.filter(n => names.includes(n.key.name));
  return vm.runInNewContext("({" + selected.map(n => source.slice(n.start, n.end)).join(",") + "})", globals);
}

module.exports = loadMethods;

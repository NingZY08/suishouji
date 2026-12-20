module.exports = {
  // 在所有测试文件加载前执行：校验必须连接 sqlite 内存库，
  // 防止绕过 npm test（如直接 npx jest）时误连真实数据库。
  setupFiles: ['<rootDir>/tests/setup-guard.js'],
};

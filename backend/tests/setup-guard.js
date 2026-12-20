// 测试安全锁：在任何测试文件加载前运行。
// 校验当前连接必须是 sqlite 内存库——若意外连到真实数据库则立即终止全部测试。
// 出现此报错意味着没有通过 npm test 运行（例如直接 npx jest），
// 缺少 cross-env 注入的 NODE_ENV=test 与 DB_DIALECT=sqlite。
const sequelize = require('../config/database');

if (sequelize.getDialect() !== 'sqlite') {
  throw new Error(
    '【测试安全锁】当前测试连接的是非 sqlite 数据库，为保护真实数据已终止。'
    + '请使用 npm test 运行测试（它会通过 cross-env 注入 NODE_ENV=test 与 DB_DIALECT=sqlite），'
    + '禁止直接执行 npx jest。'
  );
}

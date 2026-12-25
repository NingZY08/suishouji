// 恢复脚本：为 R2 中存在但 File 表缺失记录的对象重建数据库记录（反向孤儿迁移）。
// 场景：数据库记录丢失但对象存储文件仍在。归属统一记到指定用户，需人工确认。
// 运行方式：`node scripts/recover-orphan-files-reverse.js`
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const crypto = require('crypto');
const { ListObjectsV2Command, GetObjectCommand } = require('@aws-sdk/client-s3');
const { r2Client, r2Config, buildPublicUrl } = require('../config/r2');
const { File, User } = require('../models');

const streamToBuffer = (body) => new Promise((resolve, reject) => {
  const chunks = [];
  body.on('data', (c) => chunks.push(c));
  body.on('end', () => resolve(Buffer.concat(chunks)));
  body.on('error', reject);
});

(async () => {
  const ning = await User.findOne({ where: { username: 'NingZY' } });
  const list = await r2Client.send(new ListObjectsV2Command({ Bucket: r2Config.bucket }));
  const objects = list.Contents || [];
  console.log(`R2 对象总数: ${objects.length}`);
  for (const o of objects) {
    const exist = await File.findOne({ where: { key: o.Key } });
    if (exist) { console.log(`已有, 跳过: ${o.Key.slice(0, 40)}`); continue; }
    const obj = await r2Client.send(new GetObjectCommand({ Bucket: r2Config.bucket, Key: o.Key }));
    const buf = await streamToBuffer(obj.Body);
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    const clash = await File.findOne({ where: { hash } });
    if (clash) { console.log(`同内容, 跳过: ${o.Key.slice(0, 40)}`); continue; }
    await File.create({ userId: ning.id, hash, key: o.Key, url: buildPublicUrl(o.Key), size: o.Size });
    console.log(`已建: ${o.Key.slice(0, 40)} ${buf.length}B`);
  }
  console.log('最终记录数:', await File.count());
  process.exit(0);
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });

/* cloud-config.example.js - 云服务接入配置模板
 * 1. 复制为 cloud-config.js
 * 2. 把 YOUR_PUBLISHABLE_KEY_HERE 换成你自己的 WorkBuddy Cloud publishableKey
 * 3. cloud-config.js 已在 .gitignore 中排除，不会上传
 * publishableKey 绑定到你自己的云应用实例，是敏感信息，请勿提交到公开仓库。
 * 纯本地离线使用不需要配置此 key，只有云端登录/同步/公众查询等页面需要。
 */
window.WorkbuddyCloudConfig = {
  publishableKey: 'YOUR_PUBLISHABLE_KEY_HERE'
};

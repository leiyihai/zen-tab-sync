"use strict";

/**
 * 百度网盘 API 客户端
 * 处理 OAuth 2.0 认证和文件操作
 */

// 百度 OAuth 2.0 端点
const BAIDU_OAUTH_AUTHORIZE = "https://openapi.baidu.com/oauth/2.0/authorize";
const BAIDU_OAUTH_TOKEN = "https://openapi.baidu.com/oauth/2.0/token";
const BAIDU_API_BASE = "https://pan.baidu.com/rest/2.0/xpan";

// 回调地址（使用浏览器 identity API 的 redirect_uri）
const REDIRECT_URI = browser.identity.getRedirectURL("baidu-oauth");

const BaiduApi = {
  /**
   * 获取授权 URL
   */
  async getAuthUrl() {
    const appKey = await Storage.get(Storage.keys.BAIDU_APP_KEY);
    if (!appKey) {
      throw new Error("请先在设置中配置百度网盘 App Key");
    }

    const params = new URLSearchParams({
      client_id: appKey,
      response_type: "code",
      redirect_uri: REDIRECT_URI,
      scope: "basic,netdisk",
      display: "popup",
    });

    return `${BAIDU_OAUTH_AUTHORIZE}?${params.toString()}`;
  },

  /**
   * 启动 OAuth 授权流程
   * 使用 browser.identity.launchWebAuthFlow
   */
  async authorize() {
    const appKey = await Storage.get(Storage.keys.BAIDU_APP_KEY);
    if (!appKey) {
      throw new Error("请先在设置中配置百度网盘 App Key");
    }

    const authUrl = `${BAIDU_OAUTH_AUTHORIZE}?${new URLSearchParams({
      client_id: appKey,
      response_type: "code",
      redirect_uri: REDIRECT_URI,
      scope: "basic,netdisk",
      display: "popup",
    }).toString()}`;

    try {
      const redirectUrl = await browser.identity.launchWebAuthFlow({
        url: authUrl,
        interactive: true,
      });

      // 从 redirect URL 中提取 authorization code
      const url = new URL(redirectUrl);
      const code = url.searchParams.get("code");
      const error = url.searchParams.get("error");

      if (error) {
        throw new Error(`授权失败: ${error} (${url.searchParams.get("error_description") || ""})`);
      }

      if (!code) {
        throw new Error("未获取到授权码");
      }

      // 用 authorization code 换取 access token
      await this.exchangeCodeForToken(code);
      return true;
    } catch (e) {
      console.error("[ZenTabSync] OAuth error:", e);
      throw e;
    }
  },

  /**
   * 用 authorization code 换取 access token
   */
  async exchangeCodeForToken(code) {
    const [appKey, secretKey] = await Storage.getMany([
      Storage.keys.BAIDU_APP_KEY,
      Storage.keys.BAIDU_SECRET_KEY,
    ]);

    const response = await fetch(BAIDU_OAUTH_TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: appKey,
        client_secret: secretKey,
        redirect_uri: REDIRECT_URI,
      }).toString(),
    });

    if (!response.ok) {
      throw new Error(`Token 请求失败: HTTP ${response.status}`);
    }

    const data = await response.json();
    if (data.error) {
      throw new Error(`Token 错误: ${data.error} - ${data.error_description || ""}`);
    }

    await Storage.saveBaiduToken(data);
    return data;
  },

  /**
   * 刷新 access token
   */
  async refreshToken() {
    const [appKey, secretKey, refreshToken] = await Storage.getMany([
      Storage.keys.BAIDU_APP_KEY,
      Storage.keys.BAIDU_SECRET_KEY,
      Storage.keys.BAIDU_REFRESH_TOKEN,
    ]);

    if (!refreshToken) {
      throw new Error("没有可用的 Refresh Token，请重新授权");
    }

    const response = await fetch(BAIDU_OAUTH_TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: appKey,
        client_secret: secretKey,
      }).toString(),
    });

    if (!response.ok) {
      throw new Error(`Token 刷新失败: HTTP ${response.status}`);
    }

    const data = await response.json();
    if (data.error) {
      await Storage.clearBaiduAuth();
      throw new Error(`Token 刷新错误: ${data.error} - ${data.error_description || ""}`);
    }

    await Storage.saveBaiduToken(data);
    return data;
  },

  /**
   * 获取有效的 access token，必要时自动刷新
   */
  async getValidAccessToken() {
    const [accessToken, expiry] = await Storage.getMany([
      Storage.keys.BAIDU_ACCESS_TOKEN,
      Storage.keys.BAIDU_TOKEN_EXPIRY,
    ]);

    if (!accessToken) {
      throw new Error("未登录百度网盘，请先授权");
    }

    // 如果 token 将在 5 分钟内过期，提前刷新
    if (expiry && Date.now() > expiry - 5 * 60 * 1000) {
      const newData = await this.refreshToken();
      return newData.access_token;
    }

    return accessToken;
  },

  /**
   * 发送百度网盘 API 请求（自动处理 token 刷新）
   */
  async apiRequest(endpoint, params = {}, method = "GET") {
    const accessToken = await this.getValidAccessToken();
    const url = new URL(`${BAIDU_API_BASE}${endpoint}`);

    // 附加 access_token
    url.searchParams.set("access_token", accessToken);

    if (method === "GET") {
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
      }
    }

    const options = {
      method,
      headers: method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {},
    };

    if (method === "POST") {
      options.body = new URLSearchParams(params).toString();
    }

    const response = await fetch(url.toString(), options);
    const data = await response.json();

    // Token 过期时自动刷新并重试一次
    if (data.errno === 110 || data.error_code === 110) {
      await Storage.clearBaiduAuth();
      const newToken = await this.refreshToken();
      url.searchParams.set("access_token", newToken.access_token);
      const retryResponse = await fetch(url.toString(), options);
      return retryResponse.json();
    }

    return data;
  },

  /**
   * 获取网盘用户信息
   */
  async getUserInfo() {
    return this.apiRequest("/userinfo");
  },

  /**
   * 获取网盘配额
   */
  async getQuota() {
    return this.apiRequest("/quota", { checkfree: 1, checkexpire: 1 });
  },

  /**
   * 上传文件（文本内容）
   */
  async uploadText(path, content) {
    // 编码路径
    const encodedPath = encodeURIComponent(path);

    // 先创建文件（预上传）
    const precreate = await this.apiRequest(
      "/file",
      {
        method: "precreate",
        path: encodedPath,
        size: new Blob([content]).size,
        isdir: 0,
        autoinit: 1,
        rtype: 3, // 覆盖
      },
      "POST"
    );

    if (precreate.errno !== 0 && precreate.errno !== 0) {
      // 如果文件已存在，尝试直接上传
      if (precreate.errno === 31190) {
        // 文件已存在，使用 upload 覆盖
        return this.uploadContent(encodedPath, content);
      }
      throw new Error(`预创建文件失败: ${precreate.errmsg || precreate.errno}`);
    }

    // 上传内容
    return this.uploadContent(encodedPath, content, precreate.uploadid);
  },

  /**
   * 实际上传文件内容
   */
  async uploadContent(encodedPath, content, uploadId) {
    const blockSize = 4 * 1024 * 1024; // 4MB 分片
    const contentBytes = new TextEncoder().encode(content);
    const totalSize = contentBytes.length;

    if (totalSize <= blockSize) {
      // 小文件直接上传
      return this.apiRequest(
        "/file",
        {
          method: "upload",
          path: encodedPath,
          uploadid: uploadId || "",
          type: "tmpfile",
          file: await this.blobToBase64(
            new Blob([contentBytes], { type: "application/octet-stream" })
          ),
        },
        "POST"
      );
    }

    // 大文件分片上传
    const blockCount = Math.ceil(totalSize / blockSize);
    const results = [];

    for (let i = 0; i < blockCount; i++) {
      const start = i * blockSize;
      const end = Math.min(start + blockSize, totalSize);
      const block = new Blob([contentBytes.slice(start, end)], {
        type: "application/octet-stream",
      });

      const result = await this.apiRequest(
        "/file",
        {
          method: "upload",
          path: encodedPath,
          uploadid: uploadId || "",
          partseq: i,
          type: "tmpfile",
          file: await this.blobToBase64(block),
        },
        "POST"
      );

      results.push(result);
      if (result.errno !== 0) {
        throw new Error(`分片 ${i} 上传失败: ${result.errmsg || result.errno}`);
      }
    }

    return { errno: 0, block_list: results.map((r) => r.md5) };
  },

  /**
   * Blob 转 Base64
   */
  async blobToBase64(blob) {
    const reader = new FileReader();
    return new Promise((resolve, reject) => {
      reader.onload = () => {
        const base64 = reader.result.split(",")[1];
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  },

  /**
   * 下载文件内容
   */
  async downloadText(path) {
    const encodedPath = encodeURIComponent(path);

    // 先获取文件元数据
    const meta = await this.apiRequest("/filemetas", {
      path: encodedPath,
      dlink: 1,
    });

    if (meta.errno !== 0) {
      // 文件不存在
      if (meta.errno === 31066) {
        return null;
      }
      throw new Error(`获取文件元数据失败: ${meta.errmsg || meta.errno}`);
    }

    const fileList = meta.list || meta.info;
    if (!fileList || fileList.length === 0) {
      return null;
    }

    const fileInfo = Array.isArray(fileList) ? fileList[0] : fileList;
    const dlink = fileInfo.dlink;

    if (!dlink) {
      throw new Error("无法获取文件下载链接");
    }

    const response = await fetch(dlink);
    if (!response.ok) {
      throw new Error(`下载文件失败: HTTP ${response.status}`);
    }

    return response.text();
  },

  /**
   * 删除文件
   */
  async deleteFile(path) {
    const encodedPath = encodeURIComponent(path);
    return this.apiRequest(
      "/filemanager",
      {
        opera: "delete",
        async: 1,
        filelist: JSON.stringify([encodedPath]),
        ondup: "overwrite",
      },
      "POST"
    );
  },

  /**
   * 获取文件列表
   */
  async listFiles(dir) {
    const encodedDir = encodeURIComponent(dir || "/");
    return this.apiRequest("/file", {
      method: "list",
      dir: encodedDir,
      order: "time",
      desc: 1,
    });
  },

  /**
   * 检查是否已登录且 token 有效
   */
  async isAuthenticated() {
    try {
      const accessToken = await Storage.get(Storage.keys.BAIDU_ACCESS_TOKEN);
      if (!accessToken) return false;

      const expiry = await Storage.get(Storage.keys.BAIDU_TOKEN_EXPIRY);
      if (expiry && Date.now() > expiry) {
        // Token 已过期，尝试刷新
        try {
          await this.refreshToken();
          return true;
        } catch {
          return false;
        }
      }

      // 验证 token 是否有效
      const userInfo = await this.getUserInfo();
      return userInfo.errno === 0;
    } catch {
      return false;
    }
  },

  /**
   * 登出
   */
  async logout() {
    await Storage.clearBaiduAuth();
  },
};

if (typeof globalThis !== "undefined") {
  globalThis.BaiduApi = BaiduApi;
}

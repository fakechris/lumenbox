export const UI_NEXT_FILES: Record<string, readonly [string, string]> = {
  "ui.next.screen.fileNotFound": ["这个文件不存在或已被移除。返回文件列表并选择其他文件，或请智能体重新生成。", "This file is missing or was removed. Go back to Files and choose another file, or ask the agent to recreate it."],
  "ui.next.screen.fileAccessDenied": ["沙盒不允许读取这个文件。返回文件列表，或请管理员恢复读取权限。", "The sandbox does not allow reading this file. Go back to Files or ask its owner to restore access."],
  "ui.next.screen.fileUnavailable": ["无法连接到沙盒。检查或启动沙盒后重试。", "The sandbox could not be reached. Check or start it, then retry."],
  "ui.next.screen.fileTooLarge": ["文件太大，无法预览或下载。请压缩归档或拆分为更小的部分，再让智能体提供。", "The file is too large to preview or download. Archive/compress it or split it into smaller parts, then ask the agent to share those."],
  "ui.next.screen.imagePreviewFailed": ["文件可以读取，但浏览器无法显示此图片。请下载后查看。", "The image file was read, but this browser could not display it. Download it to inspect it."],
  "ui.next.screen.retryFile": ["重试", "Retry"],
};

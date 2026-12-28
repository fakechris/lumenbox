/** Delivered files on the page (INV-2740): one entry per file, its versions, and a kind the page cannot show. */
export const UI_NEXT_DELIVERED: Record<string, readonly [string, string]> = {
  "ui.next.delivered.incomplete": ["文件可下载，当前版本要求的核验尚未完成。", "Files are available. The requested check remains incomplete for this version."],
  "ui.next.delivered.pending": ["{file}已有复算记录，尚未提取成品中的值。", "Reference recorded for {file}. Values have yet to be extracted."],
  "ui.next.delivered.valuesMatch": ["{file}的两次命令输出相同。未确认方法独立性或覆盖范围。", "Both command outputs match for {file}. Independence and coverage are unconfirmed."],
  "ui.next.delivered.valuesDiffer": ["{file}的两次命令输出不同。", "The two command outputs differ for {file}."],
  "ui.next.delivered.absent": ["此版本没有可核对的命令输出记录。", "No recorded command output comparison for this version."],
  "ui.next.delivered.equal": ["{file}与核验命令输出逐字节相同。方法独立性尚未确认。", "{file} matches command output byte for byte. Independence has not been established."],
  "ui.next.delivered.different": ["{file}与核验命令输出不同。请检查内容和格式。", "{file} differs from command output. Check content and formatting."],
  "ui.next.delivered.changed": ["比对{file}时文件发生变化或无法重读。", "Files changed or could not be reread while checking {file}."],
  "ui.next.delivered.failed": ["{file}的核验命令未成功。", "The check command for {file} did not succeed."],
  "ui.next.delivered.versions": ["{n}个版本", "{n} versions"],
  "ui.next.delivered.newest": ["最新", "newest"],
  "ui.next.delivered.loading": ["正在加载正文…", "Loading document…"],
  "ui.next.delivered.expand": ["放大阅读", "Expand reader"],
  "ui.next.delivered.exit": ["退出阅读", "Exit reader"],
  "ui.next.delivered.noPreview": ["这种文件不能在这里显示，可以下载后打开。", "This kind of file cannot be shown here; download it to open it."],
};

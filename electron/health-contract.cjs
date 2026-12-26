const channels = {
  desktop: ["stable", "beta", "dev"],
  ios: ["appstore", "testflight", "dev"],
  android: ["standard", "gms", "dev"],
};
const fields = ["schema", "id", "platform", "version", "build", "osMajor", "channel", "startup", "session", "anr", "safeMode", "os", "stackHash"];
const matches = (value, pattern) => typeof value === "string" && pattern.test(value);

function valid(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return false;
  const { schema, id, platform, version, build, osMajor, channel, startup, session, anr, safeMode, os, stackHash } = record;
  return schema === 1 && Object.keys(record).every(key => fields.includes(key))
    && matches(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    && typeof platform === "string" && Object.hasOwn(channels, platform) && channels[platform].includes(channel)
    && matches(version, /^\d{1,6}(?:\.\d{1,6}){0,3}$/) && matches(build, /^\d{1,20}$/)
    && Number.isInteger(osMajor) && osMajor >= 1 && osMajor <= 999
    && (platform === "desktop" ? ["macos", "windows", "linux"].includes(os) : os === undefined)
    && ["ready", "failed", "unknown"].includes(startup)
    && ["clean", "crash", "unknown"].includes(session)
    && (anr === null || (platform === "android" && typeof anr === "boolean"))
    && typeof safeMode === "boolean" && (stackHash === undefined || matches(stackHash, /^[a-f0-9]{64}$/));
}

module.exports = { valid, fields };

const channels = {
  desktop: ["stable", "beta", "dev"],
  ios: ["appstore", "testflight", "dev"],
  android: ["standard", "gms", "dev"],
};
const common = ["schema", "id", "platform", "version", "build", "osMajor", "channel"];
const fields = [...common, "startup", "session", "anr", "safeMode", "os", "stackHash"];
const matches = (value, pattern) => typeof value === "string" && pattern.test(value);

function validRelease(record, allowed) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return false;
  const { schema, id, platform, version, build, osMajor, channel, os } = record;
  return schema === 1 && Object.keys(record).every(key => allowed.includes(key))
    && matches(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    && typeof platform === "string" && Object.hasOwn(channels, platform) && channels[platform].includes(channel)
    && matches(version, /^\d{1,6}(?:\.\d{1,6}){0,3}$/) && matches(build, /^\d{1,20}$/)
    && Number.isInteger(osMajor) && osMajor >= 1 && osMajor <= 999
    && (platform === "desktop" ? ["macos", "windows", "linux"].includes(os) : os === undefined);
}

function valid(record) {
  if (!validRelease(record, fields)) return false;
  const { startup, session, anr, platform, safeMode, stackHash } = record;
  return ["ready", "failed", "unknown"].includes(startup)
    && ["clean", "crash", "unknown"].includes(session)
    && (anr === null || (platform === "android" && typeof anr === "boolean"))
    && typeof safeMode === "boolean" && (stackHash === undefined || matches(stackHash, /^[a-f0-9]{64}$/));
}

const journeyFields = [...common, "os", "event", "outcome", "duration", "code"];
const buckets = ["lt1s", "1to5s", "5to30s", "30to120s", "ge120s"];

function validJourney(record) {
  if (!validRelease(record, journeyFields)) return false;
  const { event, outcome, duration, code, platform, channel } = record;
  if (!["login", "first_reply", "notification", "share"].includes(event)) return false;
  if (platform === "android" && (channel === "dev" || (event === "notification" && channel !== "gms"))) return false;
  if (outcome === "started") return duration === "none" && code === "none";
  if (!buckets.includes(duration)) return false;
  if (outcome === "success") return code === "none";
  if (outcome === "interrupted") return ["cancelled", "abandoned"].includes(code);
  return outcome === "failure" && ["network", "auth", "invalid", "timeout", "unavailable", "other"].includes(code);
}

module.exports = { valid, fields, validJourney, journeyFields, buckets };

export function memorySkillsBox() {
  const files = new Map<string, string>();
  const directories = new Set<string>();
  let failMkdir = false;
  const box = {
    listDir: async (path: string) => {
      const prefix = `${path.replace(/\/+$/, "")}/`;
      const entries = new Map<string, string>();
      for (const directory of directories) {
        const rest = directory.startsWith(prefix) ? directory.slice(prefix.length) : "";
        if (rest !== "" && !rest.includes("/")) entries.set(rest, "directory");
      }
      for (const file of files.keys()) {
        const rest = file.startsWith(prefix) ? file.slice(prefix.length) : "";
        if (rest !== "" && !rest.includes("/")) entries.set(rest, "file");
      }
      return { entries: [...entries].map(([name, type]) => ({ name, type })) };
    },
    readFile: async (path: string) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`no file ${path}`);
      return { content };
    },
    uploadFile: async (path: string, base64: string) => {
      files.set(path, Buffer.from(base64, "base64").toString("utf8"));
    },
    exec: async (command: string) => {
      if (command.startsWith("cat ")) {
        const path = command.slice(4).split(/\s/, 1)[0]!;
        return { stdout: files.get(path) ?? "" };
      }
      if (command.startsWith("mkdir -p ")) {
        if (failMkdir) throw new Error("mkdir denied");
        for (const path of command.slice(9).split(/\s+/)) {
          let current = "";
          for (const part of path.split("/").filter(Boolean)) {
            current += `/${part}`;
            directories.add(current);
          }
        }
      }
      return { stdout: "" };
    },
  };
  return { box, files, setFailMkdir: (value: boolean) => { failMkdir = value; } };
}

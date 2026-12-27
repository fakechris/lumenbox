import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// This is a deployment command for a host-local server. No Docker access from the admin API.
export function postgresCompose(project: string, port: number) {
  if (!/^lumenbox-[a-f0-9]{16}$/.test(project) || !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid deployment");
  return `name: ${project}
services:
  postgres:
    image: postgres:16-alpine
    profiles: [postgres]
    restart: unless-stopped
    ports: ["127.0.0.1:${port}:5432"]
    volumes: ["data:/var/lib/postgresql/data"]
    # Only local docker exec needs administrative access. The server gets a separate login.
    entrypoint: ["/bin/sh", "-ec"]
    command:
      - |
        export POSTGRES_PASSWORD="$$(head -c 48 /dev/urandom | base64)"
        exec docker-entrypoint.sh postgres
    healthcheck:
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]
      interval: 2s
      timeout: 3s
      retries: 45
volumes:
  data: {}
`;
}

export function startPostgres(directory: string, port: number) {
  const project = "lumenbox-" + randomBytes(8).toString("hex");
  const yaml = postgresCompose(project,port);
  // Never adopt an existing deployment, including the volumes of a failed setup.
  mkdirSync(directory,{mode:0o700});
  const file = join(directory,"compose.yaml");
  writeFileSync(file,yaml,{flag:"wx",mode:0o600});
  const args = ["compose","-p",project,"-f",file,"--profile","postgres"];
  function compose(command: string[], input?: string) {
    const result = spawnSync("docker",[...args,...command],{cwd:directory,input,stdio:"pipe",timeout:300_000});
    if (result.status !== 0) throw new Error("Check the Docker context, Compose version, port and image pull.");
  }
  compose(["up","-d","--wait","--wait-timeout","100","postgres"]);
  const password = randomBytes(36).toString("hex");
  const uriPath = join(directory,"database-uri");
  writeFileSync(uriPath,`postgresql://lumenbox:${password}@127.0.0.1:${port}/lumenbox\n`,{flag:"wx",mode:0o600});
  // psql's password prompt encrypts on the client. Neither argv nor Compose carries credentials.
  compose(["exec","-T","postgres","psql","-X","-U","postgres","-v","ON_ERROR_STOP=1"],
    ["CREATE ROLE lumenbox LOGIN;","\\password lumenbox",password,password,"CREATE DATABASE lumenbox OWNER lumenbox;",""].join("\n"));
  return uriPath;
}

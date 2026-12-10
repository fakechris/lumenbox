/** The errors the Docker layer throws, apart from the layer so that what it is made of can name them without importing it. */

export class DockerError extends Error {
  constructor(
    message: string,
    readonly stderr = ""
  ) {
    super(message);
    this.name = "DockerError";
  }
}

export class RecreateRefusedError extends DockerError {}

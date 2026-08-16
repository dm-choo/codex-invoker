import { readFile } from "node:fs/promises";
import { NotFoundError } from "../errors.js";
import { registrySchema, type ProjectConfig } from "./schema.js";

export class ProjectRegistry {
  readonly projects: ReadonlyMap<string, ProjectConfig>;

  constructor(projects: ProjectConfig[]) {
    this.projects = new Map(projects.map((project) => [project.slug, project]));
  }

  static async load(path: string): Promise<ProjectRegistry> {
    const raw = JSON.parse(await readFile(path, "utf8")) as unknown;
    const parsed = registrySchema.parse(raw);
    return new ProjectRegistry(parsed.projects);
  }

  get(slug: string): ProjectConfig {
    const project = this.projects.get(slug);
    if (!project) throw new NotFoundError("project_not_found", `unknown project: ${slug}`);
    return project;
  }

  list(): ProjectConfig[] {
    return [...this.projects.values()];
  }
}

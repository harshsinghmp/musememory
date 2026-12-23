import { spawn } from "node:child_process";
import { resolve } from "node:path";
import {
  addProjectToRegistry,
  listProjects,
  removeProjectFromRegistry,
  resolveProjectsRegistryPath,
  resolveRegisteredOrDiscoveredProject,
} from "../projects/registry.ts";
import { fail, usageError, type ParsedArgs } from "./shared.ts";

/**
 * T-512 (Phase 1): `memory projects list|add|remove|open`
 * Manages ~/.config/musememory/projects.json and discovers ~/.memory + current .memory
 * without ever writing directly to `.memory/`.
 */
export async function handleProjectsCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const sub = positional[0] ?? "list";
  const registryPath = flags["registry"] ? resolve(flags["registry"]) : resolveProjectsRegistryPath();

  if (sub === "list" || sub === "ls") {
    const scanRoots = flags["scan"]
      ? flags["scan"].split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;
    const projects = listProjects({
      cwd: flags["dir"] || process.cwd(),
      registryPath,
      scanRoots,
      discover: flags["registered-only"] !== "true",
    });

    if (flags["json"] === "true") {
      console.log(JSON.stringify({ registryPath, projects }, null, 2));
      return 0;
    }

    if (projects.length === 0) {
      console.log("No registered or discovered projects found.");
      return 0;
    }

    console.log(`Projects (${projects.length}) — registry: ${registryPath}`);
    for (const p of projects) {
      const origin = p.registered && p.discovered
        ? "registered+discovered"
        : p.registered
        ? "registered"
        : "discovered";
      console.log(`- ${p.name} [${p.scope}/${p.status}] (${origin}, ${p.memoryCount} memories)`);
      console.log(`  path: ${p.path}`);
      console.log(`  store: ${p.memoryDir}`);
    }
    return 0;
  }

  if (sub === "add") {
    const targetPath = positional[1] || flags["dir"] || process.cwd();
    try {
      const entry = addProjectToRegistry(targetPath, {
        name: flags["name"],
        registryPath,
      });
      if (flags["json"] === "true") {
        console.log(JSON.stringify(entry, null, 2));
      } else {
        console.log(`Added project '${entry.name}' (${entry.path}) -> ${registryPath}`);
      }
      return 0;
    } catch (err: unknown) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  }

  if (sub === "remove" || sub === "rm") {
    const target = positional[1];
    if (!target) {
      return usageError("projects remove requires <name|path>");
    }
    const res = removeProjectFromRegistry(target, { registryPath });
    if (!res.removed) {
      return fail(`project '${target}' not found in registry (${registryPath})`);
    }
    if (flags["json"] === "true") {
      console.log(JSON.stringify({ removed: true, project: res.project }, null, 2));
    } else {
      console.log(`Removed project '${res.project?.name ?? target}' from ${registryPath}`);
    }
    return 0;
  }

  if (sub === "open") {
    const target = positional[1];
    if (!target) {
      return usageError("projects open requires <name|path>");
    }
    const project = resolveRegisteredOrDiscoveredProject(target, {
      cwd: flags["dir"] || process.cwd(),
      registryPath,
    });
    if (!project) {
      return fail(`project '${target}' not found in registry or current workspace`);
    }

    const args = ["studio", "--dir", project.scope === "global" ? project.memoryDir : project.path];
    if (project.scope === "global") {
      args.push("--global");
    }
    if (flags["port"]) {
      args.push("--port", flags["port"]);
    }

    const binPath = process.argv[1] || "musememory";
    const cmd = process.argv[0] || "bun";

    if (flags["dry-run"] === "true") {
      console.log(
        JSON.stringify(
          {
            dryRun: true,
            project,
            command: [cmd, binPath, ...args],
          },
          null,
          2,
        ),
      );
      return 0;
    }

    console.log(`Launching Studio for '${project.name}' (${project.path})...`);
    const child = spawn(cmd, [binPath, ...args], {
      stdio: "inherit",
    });

    return await new Promise<number>((resolveExit) => {
      const forwardSignal = (sig: NodeJS.Signals) => {
        try {
          child.kill(sig);
        } catch {}
      };
      process.on("SIGINT", forwardSignal);
      process.on("SIGTERM", forwardSignal);
      child.on("exit", (code) => {
        process.off("SIGINT", forwardSignal);
        process.off("SIGTERM", forwardSignal);
        resolveExit(code ?? 0);
      });
      child.on("error", (err) => {
        process.off("SIGINT", forwardSignal);
        process.off("SIGTERM", forwardSignal);
        console.error(`Error launching Studio: ${err.message}`);
        resolveExit(1);
      });
    });
  }

  return usageError("projects requires list|add|remove|open");
}

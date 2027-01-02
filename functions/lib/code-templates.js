// What a new repo can start with (kanasaka.com/code/new): a README, a .ksignore from a template, and a LICENSE from the SPDX list.
// .ksignore uses .gitignore's syntax; KS_Cloud's clones, the runner and the web editor read it (plan Phase 2).
import { LICENSE_TEXTS } from "./code-license-texts.js";

const COMMON = ["# Editors and systems", ".DS_Store", "Thumbs.db", ".idea/", ".vscode/", "*.swp", "", "# Secrets", ".env", ".env.*", "!.env.example", ""];

export const IGNORE_TEMPLATES = {
  node: { label: "Node", lines: ["# Node", "node_modules/", "dist/", "build/", ".next/", "coverage/", "*.log", "npm-debug.log*", ".npm/", ".cache/"] },
  python: { label: "Python", lines: ["# Python", "__pycache__/", "*.py[cod]", ".venv/", "venv/", "*.egg-info/", "dist/", "build/", ".pytest_cache/", ".mypy_cache/", ".coverage"] },
  rust: { label: "Rust", lines: ["# Rust", "target/", "**/*.rs.bk"] },
  go: { label: "Go", lines: ["# Go", "bin/", "*.exe", "*.test", "*.out", "vendor/"] },
  tauri: { label: "Tauri", lines: ["# Tauri (Rust + web front end)", "node_modules/", "dist/", "src-tauri/target/", "src-tauri/gen/"] },
  java: { label: "Java", lines: ["# Java", "*.class", "*.jar", "target/", "build/", ".gradle/", "out/"] },
  c: { label: "C/C++", lines: ["# C/C++", "*.o", "*.obj", "*.so", "*.dll", "*.dylib", "*.a", "*.exe", "build/", "cmake-build-*/"] },
  unity: { label: "Unity", lines: ["# Unity", "[Ll]ibrary/", "[Tt]emp/", "[Oo]bj/", "[Bb]uild/", "[Bb]uilds/", "[Ll]ogs/", "[Uu]ser[Ss]ettings/", "*.csproj", "*.sln"] },
};

export function ignoreFile(key) {
  const t = IGNORE_TEMPLATES[key];
  return t ? [...t.lines, "", ...COMMON].join("\n") : null;
}

/** The licenses offered, with a one-line summary of what each permits and requires (shown beside the choice, not legal advice). */
export const LICENSES = {
  MIT: { label: "MIT", summary: "Use, change and share freely; keep the copyright notice." },
  "Apache-2.0": { label: "Apache 2.0", summary: "Use, change and share freely; keep notices, state changes; grants patent rights." },
  "GPL-3.0-only": { label: "GPL 3.0", summary: "Share changes under the same license when you distribute; source must be available." },
  "AGPL-3.0-only": { label: "AGPL 3.0", summary: "Like GPL 3.0, and also for software offered over a network." },
  "LGPL-3.0-only": { label: "LGPL 3.0", summary: "Changes to the library stay open; programs that only use it may be closed." },
  "MPL-2.0": { label: "MPL 2.0", summary: "Changed files stay open under MPL; may be combined with other code." },
  "BSD-2-Clause": { label: "BSD 2-Clause", summary: "Use, change and share freely; keep the copyright notice." },
  "BSD-3-Clause": { label: "BSD 3-Clause", summary: "As BSD 2-Clause; the authors' names may not promote derived works." },
  Unlicense: { label: "Unlicense", summary: "Public domain: anyone may do anything with it." },
};

/** The LICENSE file's text, with the year and holder filled in where the license has a place for them. */
export function licenseFile(id, { year, holder }) {
  const text = LICENSE_TEXTS[id];
  if (!text || !LICENSES[id]) return null;
  const who = String(holder || "").replace(/[\r\n<>]/g, "").trim().slice(0, 200) || "The authors";
  const y = String(year || new Date().getUTCFullYear()).replace(/\D/g, "").slice(0, 4);
  return text
    .replace("Copyright (c) <year> <copyright holders>", `Copyright (c) ${y} ${who}`)
    .replace(/Copyright \(c\) <year> <owner>(\.?) ?/, `Copyright (c) ${y} ${who}$1`);
}

export function readmeFile(name, description) {
  const d = String(description || "").trim();
  return `# ${name}\n${d ? `\n${d}\n` : ""}`;
}

/** The starting files for a new repo from the New repo form's choices. */
export function startingFiles({ name, description, readme, ignore, license, year, holder }) {
  const files = [];
  if (readme) files.push({ path: "README.md", content: readmeFile(name, description) });
  if (ignore) {
    const text = ignoreFile(ignore);
    if (text === null) return { error: "Choose an ignore template from the list." };
    files.push({ path: ".ksignore", content: text });
  }
  if (license) {
    const text = licenseFile(license, { year, holder });
    if (text === null) return { error: "Choose a license from the list." };
    files.push({ path: "LICENSE", content: text });
  }
  return { files };
}

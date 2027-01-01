import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const docsConfigPath = path.join(root, "docs.json");

function collectNavigationPages(node, pages = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectNavigationPages(item, pages);
    return pages;
  }
  if (!node || typeof node !== "object") return pages;

  if (Array.isArray(node.pages)) {
    for (const page of node.pages) {
      if (typeof page === "string") pages.push(page);
      else collectNavigationPages(page, pages);
    }
  }

  for (const [key, value] of Object.entries(node)) {
    if (key === "pages") continue;
    if (value && typeof value === "object") collectNavigationPages(value, pages);
  }
  return pages;
}

function listFiles(dir, extension, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if ([".git", "node_modules"].includes(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(fullPath, extension, results);
    else if (entry.isFile() && entry.name.endsWith(extension)) results.push(fullPath);
  }
  return results;
}

function relativePath(filePath) {
  return path.relative(root, filePath).split(path.sep).join("/");
}

function pageFiles() {
  return listFiles(root, ".mdx")
    .filter((filePath) => !relativePath(filePath).startsWith("snippets/"))
    .sort();
}

function readFrontmatter(source) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  return match ? match[1] : null;
}

function extractRootRelativeLinks(source) {
  const withoutCode = source
    .replace(/```[\s\S]*?```/g, "")
    .replace(/~~~[\s\S]*?~~~/g, "")
    .replace(/`[^`\n]*`/g, "");

  const targets = [];
  for (const match of withoutCode.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    targets.push(match[1]);
  }
  for (const match of withoutCode.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/g)) {
    targets.push(match[1]);
  }

  return targets
    .map((target) => {
      let value = target.trim();
      if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1);
      return value.split(/\s+/)[0];
    })
    .filter((target) => target.startsWith("/") && !target.startsWith("//"));
}

function existingDocsTarget(target) {
  let pathname = target.split("#")[0].split("?")[0];
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (!pathname.startsWith("/")) return null;

  const relative = pathname.replace(/^\/+/, "");
  if (!relative) return fs.existsSync(path.join(root, "index.mdx"));

  const extension = path.posix.extname(relative).toLowerCase();
  if (extension && extension !== ".mdx") {
    const assetPath = path.join(root, relative);
    return fs.existsSync(assetPath) && fs.statSync(assetPath).isFile() ? assetPath : null;
  }

  const pagePath = extension === ".mdx" ? relative : `${relative}.mdx`;
  const candidates = [
    pagePath,
    path.posix.join(relative.replace(/\.mdx$/, ""), "index.mdx"),
    path.posix.join(relative.replace(/\.mdx$/, ""), "introduction.mdx"),
  ];
  for (const candidate of candidates) {
    const resolved = path.join(root, candidate);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
  }
  return null;
}

test("docs.json is valid JSON and every navigation page points to an existing .mdx file", () => {
  let config;
  assert.doesNotThrow(() => {
    config = JSON.parse(fs.readFileSync(docsConfigPath, "utf8"));
  }, "docs.json must be valid JSON");
  assert.ok(config && typeof config === "object", "docs.json must contain an object");

  const pages = collectNavigationPages(config.navigation);
  assert.ok(pages.length > 0, "docs.json navigation must contain pages");

  const missing = pages.filter((page) => {
    assert.equal(typeof page, "string");
    const relative = page.endsWith(".mdx") ? page : `${page}.mdx`;
    const resolved = path.join(root, relative);
    return !(fs.existsSync(resolved) && fs.statSync(resolved).isFile());
  });

  assert.deepEqual(missing, [], `Navigation pages missing .mdx files: ${missing.join(", ")}`);
});

test("navigation has no duplicate page entries", () => {
  const config = JSON.parse(fs.readFileSync(docsConfigPath, "utf8"));
  const pages = collectNavigationPages(config.navigation).map((page) =>
    page.endsWith(".mdx") ? page.slice(0, -4) : page,
  );
  const seen = new Set();
  const duplicates = new Set();
  for (const page of pages) {
    if (seen.has(page)) duplicates.add(page);
    seen.add(page);
  }
  assert.deepEqual([...duplicates].sort(), [], `Duplicate navigation pages: ${[...duplicates].join(", ")}`);
});

test("every docs page has YAML frontmatter with a non-empty title", () => {
  const files = pageFiles();
  assert.ok(files.length > 0, "Expected to find MDX docs pages");

  const problems = [];
  for (const filePath of files) {
    const source = fs.readFileSync(filePath, "utf8");
    const frontmatter = readFrontmatter(source);
    if (!frontmatter) {
      problems.push(`${relativePath(filePath)}: missing YAML frontmatter`);
      continue;
    }
    const titleMatch = /^title:\s*(.+?)\s*$/m.exec(frontmatter);
    const title = titleMatch
      ? titleMatch[1].replace(/\s+#.*$/, "").trim().replace(/^(['"])(.*)\1$/, "$2").trim()
      : "";
    if (!title) problems.push(`${relativePath(filePath)}: missing non-empty frontmatter title`);
  }

  assert.deepEqual(problems, [], problems.join("\n"));
});

test("root-relative links resolve to existing docs pages or static assets", () => {
  const files = pageFiles();
  const checked = [];
  const broken = [];

  for (const filePath of files) {
    const source = fs.readFileSync(filePath, "utf8");
    for (const target of extractRootRelativeLinks(source)) {
      checked.push(target);
      if (!existingDocsTarget(target)) {
        broken.push(`${relativePath(filePath)} -> ${target}`);
      }
    }
  }

  assert.ok(checked.length > 0, "Expected to find root-relative links to validate");
  assert.deepEqual(broken, [], `Broken root-relative links:\n${broken.join("\n")}`);
});

// マーケットプレイスに載せているプラグインの version と git タグ（<プラグイン名>--v<version>）を揃える。
//
//   node scripts/versions.mts check  タグのある version のまま、配布する内容が変わっていないかを調べる
//   node scripts/versions.mts tag    まだタグのない version のタグを作り、origin に push する（CI が実行する）
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";

type Marketplace = { plugins: { name: string; source: string | Record<string, unknown> }[] };

const root = resolve(import.meta.dirname, "..");

// 変わっても利用者の動作に影響しないため、version を上げなくてよいもの。
const NOT_RELEASED = ["README.md", "test"];

const readJson = <T,>(...segments: string[]): T => JSON.parse(readFileSync(join(root, ...segments), "utf8")) as T;

function git(...args: string[]): string {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

const plugins = readJson<Marketplace>(".claude-plugin", "marketplace.json").plugins.flatMap(({ name, source }) => {
  if (typeof source !== "string") return []; // 別リポジトリのプラグインは、そのリポジトリでタグを付ける。
  const dir = posix.normalize(source);
  const { version } = readJson<{ version?: string }>(dir, ".claude-plugin", "plugin.json");
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
    throw new Error(`${dir}/.claude-plugin/plugin.json の version を x.y.z の形で書いてください`);
  }
  const tag = `${name}--v${version}`;
  return [{ dir, tag, tagged: git("tag", "--list", tag) !== "" }];
});

function checkVersions(): boolean {
  let ok = true;
  for (const { dir, tag, tagged } of plugins) {
    if (!tagged) {
      console.log(`${tag}: 未リリース`);
      continue;
    }
    const excludes = NOT_RELEASED.map((file) => `:(exclude)${dir}/${file}`);
    const changed = git("diff", "--name-only", `refs/tags/${tag}`, "--", dir, ...excludes);
    if (changed === "") {
      console.log(`${tag}: リリース済み、変更なし`);
      continue;
    }
    ok = false;
    console.error(
      `${tag}: リリース済みの version のまま、次のファイルが変わっています。` +
        `${dir}/.claude-plugin/plugin.json の version を上げてください\n${changed}`,
    );
  }
  return ok;
}

function createTags(): boolean {
  for (const { dir, tag, tagged } of plugins) {
    if (tagged) {
      console.log(`${tag}: リリース済み`);
      continue;
    }
    const result = spawnSync("claude", ["plugin", "tag", dir, "--push"], { cwd: root, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) return false;
  }
  return true;
}

const commands: Record<string, () => boolean> = { check: checkVersions, tag: createTags };
const command = commands[process.argv[2] ?? ""];
if (!command) {
  console.error("使い方: node scripts/versions.mts <check|tag>");
  process.exit(1);
}
if (!command()) process.exit(1);

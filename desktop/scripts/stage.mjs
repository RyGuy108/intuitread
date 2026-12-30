// Puts what the app runs into stage/: a Python of its own with the backend, and the built website.
// Needs uv (https://docs.astral.sh/uv/) and runs on the kind of computer the app is for.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PYTHON = "3.12";
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const stage = join(repo, "desktop/stage");
const windows = process.platform === "win32";
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", ...options });
const remove = (path) => rmSync(path, { recursive: true, force: true });

remove(stage);
mkdirSync(stage);

// Python, from the builds that uv uses: they work from any folder.
const python = join(stage, "python");
const download = mkdtempSync(join(tmpdir(), "intuitread-python-"));
run("uv", ["python", "install", "--no-bin", "--no-registry", "--install-dir", download, PYTHON]);
// Beside the folder itself is a link to it, named without the last number.
const version = readdirSync(download, { withFileTypes: true }).find((entry) => entry.isDirectory() && entry.name.startsWith("cpython-"));
cpSync(join(download, version.name), python, { recursive: true, verbatimSymlinks: true });
remove(download);
const program = windows ? join(python, "python.exe") : join(python, "bin", `python${PYTHON}`);
const library = windows ? join(python, "Lib") : join(python, "lib", `python${PYTHON}`);
const packages = join(library, "site-packages");

// Made for older systems than the one this runs on.
const platform = { darwin: `${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`, linux: `${process.arch === "arm64" ? "aarch64" : "x86_64"}-manylinux_2_31`, win32: "x86_64-pc-windows-msvc" };
run("uv", [
  ...["pip", "install", "--python", program, "--break-system-packages", "--link-mode", "copy"],
  ...["--only-binary", ":all:", "--python-platform", platform[process.platform]],
  ...["-r", join(repo, "backend/pyproject.toml"), "-r", join(repo, "mcp-server/pyproject.toml")],
], { env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: "13.0" } });
const ours = (source) => !/__pycache__|\.egg-info/.test(source);
for (const part of ["backend/app", "backend/migrations", "mcp-server/intuitread_mcp"]) {
  cpSync(join(repo, part), join(packages, part.split("/")[1]), { recursive: true, filter: ours });
}

// What the server never uses.
for (const name of ["test", "idlelib", "tkinter", "turtledemo", "ensurepip", "lib2to3", "pydoc_data"]) remove(join(library, name));
// asyncpg talks to PostgreSQL, which only the hosted and Docker versions have.
for (const name of readdirSync(packages)) if (/^(pip|setuptools|wheel|asyncpg)(-|$)/.test(name)) remove(join(packages, name));
for (const name of ["include", "share", "tcl", "Scripts", "libs"]) remove(join(python, name));
if (!windows) {
  // The program has all of libpython inside it.
  for (const name of readdirSync(join(python, "bin"))) if (name !== `python${PYTHON}`) remove(join(python, "bin", name));
  for (const name of readdirSync(join(python, "lib"))) if (/^(tcl|tk|itcl|thread|pkgconfig|libtcl|libtk|libpython.*\.(so|dylib))/.test(name)) remove(join(python, "lib", name));
}
// Compiled now, because the installed app may not write in its own folder. Not checked against the
// date of the source, which packaging changes.
run(program, ["-m", "compileall", "-q", "-j", "0", "--invalidation-mode", "unchecked-hash", library]);
run(program, ["-P", "-s", "-B", "-c", "import app.desktop, app.from_docker, app.main, intuitread_mcp.server"], {
  cwd: tmpdir(),
  env: { ...process.env, DATABASE_URL: "sqlite+aiosqlite://" },
});

// The website, which finds the backend at its own address.
const frontend = join(repo, "frontend");
if (!existsSync(join(frontend, "node_modules"))) run("npm", ["ci"], { cwd: frontend, shell: windows });
run("npm", ["run", "build"], { cwd: frontend, shell: windows, env: { ...process.env, NEXT_PUBLIC_API_URL: "" } });
const web = join(stage, "web");
cpSync(join(frontend, ".next/standalone"), web, { recursive: true });
cpSync(join(frontend, ".next/static"), join(web, ".next/static"), { recursive: true });
cpSync(join(frontend, "public"), join(web, "public"), { recursive: true });
// For resizing pictures on a server, which the app has none of.
for (const name of ["sharp", "@img"]) remove(join(web, "node_modules", name));
console.log(`ready in ${stage}`);

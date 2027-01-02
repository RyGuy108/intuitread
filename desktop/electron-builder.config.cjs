// How the installers are made. Each is made on the kind of computer it is for, because the Python in
// stage/ is of that kind. See docs/desktop.md for signing.

const arch = process.arch;
const mac = arch === "arm64" ? "apple-silicon" : "intel";

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "app.intuitread.desktop",
  productName: "IntuitRead",
  copyright: "Copyright © 2026 IntuitRead",
  // The names have no version in them, so that a link to the latest download never changes.
  directories: { output: "release", buildResources: "build" },
  files: ["dist/**", "package.json"],
  extraResources: [{ from: "stage", to: "server", filter: ["**/*"] }],
  // Links that the website's page /open hands over (src/links.ts). Windows is told in build/open-with.nsh.
  protocols: [{ name: "IntuitRead link", schemes: ["intuitread"] }],
  electronLanguages: ["en", "en-US"],
  publish: { provider: "github", owner: "RyGuy108", repo: "intuitread" },
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
  },
  mac: {
    category: "public.app-category.education",
    icon: "assets/icon-mac.icns",
    target: [{ target: "dmg", arch }],
    artifactName: `IntuitRead-mac-${mac}.\${ext}`,
    // Without a certificate the app is signed as nobody's. macOS then asks before the first opening,
    // but does not call it damaged.
    ...(process.env.CSC_LINK ? {} : { identity: "-" }),
    notarize: !!process.env.APPLE_API_KEY,
    // Only programs are signed one by one; the seal on the app covers the rest.
    signIgnore: ["\\.(pyc?|pyi|txt|json|js|css|html|map|woff2|svg|png|pem|typed|gz|h|c|so\\.txt)$", "/server/web/", "\\.dist-info/"],
    fileAssociations: [{ ext: "pdf", name: "PDF document", role: "Viewer", rank: "Alternate" }],
  },
  dmg: { sign: false },
  win: {
    icon: "assets/icon.png",
    target: [{ target: "nsis", arch: "x64" }],
    artifactName: "IntuitRead-windows.${ext}",
    ...(process.env.AZURE_SIGNING_ACCOUNT
      ? {
          azureSignOptions: {
            publisherName: process.env.AZURE_SIGNING_PUBLISHER,
            endpoint: process.env.AZURE_SIGNING_ENDPOINT,
            codeSigningAccountName: process.env.AZURE_SIGNING_ACCOUNT,
            certificateProfileName: process.env.AZURE_SIGNING_PROFILE,
          },
        }
      : {}),
  },
  // For one person, without an administrator's password. Removing the app leaves the library.
  nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, include: "build/open-with.nsh" },
  // The AppImage runtime that needs no extra package; the older one asks for libfuse2.
  toolsets: { appimage: "1.0.3" },
  linux: {
    icon: "assets/linux",
    syncDesktopName: true,
    executableName: "intuitread",
    category: "Education;Science",
    synopsis: "A focused workspace for understanding research papers",
    maintainer: "RyGuy108 <RyGuy108@users.noreply.github.com>",
    mimeTypes: ["application/pdf"],
    target: [
      { target: "AppImage", arch },
      { target: "deb", arch },
    ],
    artifactName: `IntuitRead-linux-${arch}.\${ext}`,
  },
};

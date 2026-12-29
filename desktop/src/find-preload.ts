import { ipcRenderer } from "electron";

window.addEventListener("DOMContentLoaded", () => {
  const input = document.querySelector("input")!;
  const count = document.querySelector("output")!;
  let last = "";
  const find = (forward: boolean) => {
    ipcRenderer.send("find", input.value, forward, input.value === last);
    last = input.value;
    if (!input.value) count.textContent = "";
  };
  input.addEventListener("input", () => find(true));
  window.addEventListener("keydown", (event) => {
    if (event.key === "Enter") find(!event.shiftKey);
    if (event.key === "Escape") ipcRenderer.send("close");
  });
  document.querySelector("#previous")!.addEventListener("click", () => find(false));
  document.querySelector("#next")!.addEventListener("click", () => find(true));
  document.querySelector("#close")!.addEventListener("click", () => ipcRenderer.send("close"));
  ipcRenderer.on("found", (_, at: number, of: number) => (count.textContent = of ? `${at} of ${of}` : "Not found"));
  ipcRenderer.on("next", (_, forward: boolean) => find(forward));
  ipcRenderer.on("focus", () => input.select());
  input.focus();
});

"use strict";
const byId = id => document.getElementById(id);
const audio = byId("audio");
const seek = byId("seek");
const toggle = byId("toggle");
const lines = Array.from(document.querySelectorAll("[data-start]"));
const clock = n => Math.floor(n / 60) + ":" + String(Math.floor(n % 60)).padStart(2, "0");

function refresh() {
  const now = audio.currentTime;
  const duration = Number.isFinite(audio.duration) ? audio.duration : 9.008;
  seek.max = duration;
  seek.value = now;
  byId("time").textContent = clock(now) + " / " + clock(duration);
  byId("fill").style.transform = "scaleX(" + now / duration + ")";
  toggle.setAttribute("aria-label", audio.paused ? "Play clip" : "Pause clip");
  byId("icon").setAttribute("d", audio.paused ? "M6 3L21 12L6 21Z" : "M5 3H10V21H5ZM14 3H19V21H14Z");
  lines.forEach((line, i) => {
    const end = lines[i+1] ? Number(lines[i+1].dataset.start) : duration;
    if (now >= Number(line.dataset.start) && now < end) line.setAttribute("aria-current", "true");
    else line.removeAttribute("aria-current");
  });
}
async function play() {
  try {
    await audio.play();
    byId("message").hidden = true;
  } catch (error) {
    if (error.name === "AbortError") return;
    byId("message").textContent = "Playback unavailable. Download the WAV to listen locally.";
    byId("message").hidden = false;
  }
}
toggle.addEventListener("click", () => audio.paused ? play() : audio.pause());
seek.addEventListener("input", () => {audio.currentTime = Number(seek.value); refresh();});
lines.forEach(line => line.addEventListener("click", () => {
  audio.currentTime = Number(line.dataset.start);
  play();
}));
for (const event of ["timeupdate", "loadedmetadata", "pause", "play", "ended", "seeked"]) {
  audio.addEventListener(event, refresh);
}
audio.hidden = true;
byId("player").hidden = false;
refresh();

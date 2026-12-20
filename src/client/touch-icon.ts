/**
 * The Home Screen icon, for a helm with a name, mark or colour: helm's icon
 * in its colour, with its mark on a disc of that colour in a corner, as the
 * Mac app's Dock badge draws it (apps/macos/helm.swift). So two helms added
 * to a phone's Home Screen are told apart.
 *
 * Only a browser has the emoji font to draw a mark, so the page draws it,
 * with a canvas, and sends the PNG to the server, which serves it at
 * `/apple-touch-icon.png` while the identity is unchanged (src/web/server.ts).
 * A served address, rather than a data: URL set by script, is what iOS is
 * sure to fetch when the user taps Add to Home Screen.
 *
 * iOS never changes an icon already on the Home Screen: one added before a
 * change keeps its old look until it is removed and added again.
 */

import {
  badgeIdentity,
  type InstanceIdentity,
  tintedIcon,
  touchIconHref,
  touchIconKey,
} from "../shared/instance.ts";
import type { ClientMessage } from "../web/protocol.ts";

export const TOUCH_ICON_SIZE = 180;

/** Where the disc sits, in a 180 icon: clear of iOS's rounded corner. */
const DISC = { x: 52, y: 128, radius: 37 };
/** Where helm's wheel sits in the plain PNG, for the tinted SVG over it. */
const WHEEL = { at: 20, size: 140 };

/** Dark or white, whichever reads on `hex`; as `ink` in helm.swift. */
export function inkOn(hex: string): string {
  const full = hex.length === 4
    ? [...hex.slice(1)].map((digit) => digit + digit).join("")
    : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((at) =>
    parseInt(full.slice(at, at + 2), 16) / 255
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? "#3d1a08" : "#ffffff";
}

function image(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`could not load ${src.slice(0, 60)}`));
    img.src = src;
  });
}

/**
 * Draws the icon: the plain one, its wheel retinted when there is a colour,
 * and the mark on its disc. A PNG, base64.
 */
export async function drawTouchIcon(
  instance: InstanceIdentity,
): Promise<string> {
  const badge = badgeIdentity(instance);
  const size = TOUCH_ICON_SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d")!;
  context.drawImage(await image("/apple-touch-icon.png?plain"), 0, 0);
  if (badge.accent) {
    const svg = await (await fetch("/favicon.svg?plain")).text();
    const tinted = await image(
      `data:image/svg+xml,${encodeURIComponent(tintedIcon(svg, badge.accent))}`,
    );
    // The PNG's own background, under the wheel, then the wheel retinted.
    const [r, g, b] = context.getImageData(2, 2, 1, 1).data;
    context.fillStyle = `rgb(${r}, ${g}, ${b})`;
    context.fillRect(0, 0, size, size);
    context.drawImage(tinted, WHEEL.at, WHEEL.at, WHEEL.size, WHEEL.size);
  }
  if (badge.mark) {
    const back = badge.accent ?? "#26262b";
    context.save();
    context.shadowColor = "rgba(0, 0, 0, 0.35)";
    context.shadowBlur = size * 0.03;
    context.shadowOffsetY = size * 0.01;
    context.beginPath();
    context.arc(DISC.x, DISC.y, DISC.radius, 0, Math.PI * 2);
    context.fillStyle = back;
    context.fill();
    context.restore();
    context.lineWidth = size * 0.016;
    context.strokeStyle = "rgba(255, 255, 255, 0.92)";
    context.stroke();
    context.fillStyle = inkOn(back);
    context.textAlign = "center";
    context.textBaseline = "middle";
    let font = DISC.radius * 1.1;
    const face = (px: number) =>
      `bold ${px}px -apple-system, system-ui, "Apple Color Emoji", ` +
      `"Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    context.font = face(font);
    // Up to three glyphs: shrunk to sit inside the disc.
    const room = DISC.radius * 1.5;
    const width = context.measureText(badge.mark).width;
    if (width > room) {
      font *= room / width;
      context.font = face(font);
    }
    context.fillText(badge.mark, DISC.x, DISC.y + font * 0.06);
  }
  const url = canvas.toDataURL("image/png");
  return url.slice(url.indexOf(",") + 1);
}

/**
 * Keeps the server holding this helm's drawn icon, and the page's link
 * naming it. Drawn once per identity; sent again after each reconnect, as a
 * restarted server holds none.
 */
export class TouchIcon {
  #drawn: { key: string; png: string } | null = null;
  #sent: string | null = null;
  #want: string | undefined;

  constructor(
    private readonly send: (message: ClientMessage) => void,
    private readonly draw = drawTouchIcon,
  ) {}

  /** With `connected`, a new connection: the server may hold nothing. */
  async show(instance: InstanceIdentity, connected = false): Promise<void> {
    if (connected) this.#sent = null;
    const key = touchIconKey(instance);
    this.#want = key;
    setTouchIconLink(key);
    if (key === undefined) {
      this.#sent = null;
      return;
    }
    if (this.#sent === key) return;
    if (this.#drawn?.key !== key) {
      let png: string;
      try {
        png = await this.draw(instance);
      } catch (error) {
        // The plain icon stays: nothing is lost but the badge.
        console.warn("helm: could not draw the Home Screen icon", error);
        return;
      }
      // A newer identity may have come while this one was drawn.
      if (this.#want !== key) return;
      this.#drawn = { key, png };
    }
    this.#sent = key;
    this.send({ type: "touch-icon", key, png: this.#drawn.png });
  }
}

function setTouchIconLink(key: string | undefined): void {
  if (typeof document === "undefined") return;
  const link = document.querySelector<HTMLLinkElement>(
    'link[rel="apple-touch-icon"]',
  );
  const href = touchIconHref(key);
  if (link && link.getAttribute("href") !== href) {
    link.setAttribute("href", href);
  }
}

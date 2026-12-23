/** The same number for the same text, so a video's cover never changes. */
function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    h = (h * 31 + text.charCodeAt(i)) >>> 0;
  }
  return h;
}

/**
 * A 16:9 cover drawn from the file's name: two lights on a dark ground and a horizon. The mock has no real pictures;
 * these are different enough from each other to judge a grid of covers by.
 */
export function coverSvg(file: string): string {
  const h = hash(file);
  const hue = h % 360;
  const second = (hue + 40 + ((h >> 4) % 80)) % 360;
  const x1 = 15 + ((h >> 3) % 50);
  const x2 = 45 + ((h >> 7) % 45);
  const horizon = 52 + ((h >> 11) % 22);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice">
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 55% 14%)"/><stop offset="1" stop-color="hsl(${second} 60% 30%)"/></linearGradient>
<radialGradient id="a" cx="${x1}%" cy="38%" r="55%"><stop offset="0" stop-color="hsl(${second} 90% 68%)" stop-opacity=".85"/><stop offset="1" stop-color="hsl(${second} 90% 60%)" stop-opacity="0"/></radialGradient>
<radialGradient id="b" cx="${x2}%" cy="72%" r="45%"><stop offset="0" stop-color="hsl(${hue} 85% 62%)" stop-opacity=".7"/><stop offset="1" stop-color="hsl(${hue} 85% 60%)" stop-opacity="0"/></radialGradient>
<linearGradient id="ground" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 40% 9%)" stop-opacity=".55"/><stop offset="1" stop-color="hsl(${hue} 45% 4%)"/></linearGradient>
</defs>
<rect width="640" height="360" fill="url(#sky)"/>
<rect width="640" height="360" fill="url(#a)"/>
<rect width="640" height="360" fill="url(#b)"/>
<circle cx="${(x1 / 100) * 640}" cy="${(horizon / 100) * 360 - 30}" r="${26 + (h % 30)}" fill="hsl(${second} 95% 82%)" opacity=".9"/>
<rect y="${(horizon / 100) * 360}" width="640" height="${360 - (horizon / 100) * 360}" fill="url(#ground)"/>
</svg>`;
}

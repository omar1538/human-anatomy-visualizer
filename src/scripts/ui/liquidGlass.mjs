// Track C: "Liquid Glass" buttons, in the style of iOS 26 (styles/liquidGlass.css).
// Adds, once, the SVG filter that bends what is behind a glass button (the net, the organ) like
// a lens. Browsers that cannot use an SVG filter as a backdrop (Safari) keep a plain blur.
import '../../styles/liquidGlass.css';

const FILTER_ID = 'hav-liquid-glass';
const SVG_NS = 'http://www.w3.org/2000/svg';

function installFilter() {
  if (typeof document === 'undefined' || document.getElementById(FILTER_ID)) return;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
  // Smooth noise -> blurred -> used as a displacement map: the backdrop wobbles like thick glass.
  svg.innerHTML = `
    <filter id="${FILTER_ID}" x="0%" y="0%" width="100%" height="100%"
            color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency="0.05 0.05" numOctaves="1" seed="1"
                    result="noise" />
      <feGaussianBlur in="noise" stdDeviation="2" result="softNoise" />
      <feDisplacementMap in="SourceGraphic" in2="softNoise" scale="45"
                         xChannelSelector="R" yChannelSelector="B" result="bent" />
      <feGaussianBlur in="bent" stdDeviation="3" />
    </filter>`;
  document.body.append(svg);
}

installFilter();

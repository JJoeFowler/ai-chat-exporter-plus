```svg
<svg xmlns="http://www.w3.org/2000/svg"
     width="600"
     height="400"
     viewBox="0 0 600 400">

  <!-- This is literal source code, not a GenUI drawing. -->

  <defs>
    <radialGradient id="orb">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="45%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#312e81"/>
    </radialGradient>

    <pattern id="grid"
             width="20"
             height="20"
             patternUnits="userSpaceOnUse">
      <path d="M20 0 H0 V20"
            stroke="#334155"
            stroke-width="0.5"
            fill="none"/>
    </pattern>

    <style>
      <![CDATA[
        .orbit {
          fill: none;
          stroke: #818cf8;
          stroke-width: 1.5;
        }

        .label {
          font-family: sans-serif;
          font-size: 12px;
          fill: #e2e8f0;
        }

        .emphasis {
          font-weight: bold;
          letter-spacing: 2px;
        }
      ]]>
    </style>

    <g id="satellite">
      <rect x="-18" y="-5" width="12" height="10"
            fill="#60a5fa"/>
      <rect x="6" y="-5" width="12" height="10"
            fill="#60a5fa"/>
      <circle r="7" fill="#fbbf24"/>
    </g>
  </defs>

  <rect width="600" height="400" fill="#020617"/>
  <rect width="600" height="400" fill="url(#grid)"/>

  <g transform="translate(300 200)">
    <ellipse class="orbit" rx="180" ry="75"
             transform="rotate(0)"/>
    <ellipse class="orbit" rx="180" ry="75"
             transform="rotate(30)"/>
    <ellipse class="orbit" rx="180" ry="75"
             transform="rotate(60)"/>
    <ellipse class="orbit" rx="180" ry="75"
             transform="rotate(90)"/>
    <ellipse class="orbit" rx="180" ry="75"
             transform="rotate(120)"/>
    <ellipse class="orbit" rx="180" ry="75"
             transform="rotate(150)"/>

    <circle r="42" fill="url(#orb)"/>

    <use href="#satellite"
         transform="translate(180 0) rotate(90)"/>

    <use href="#satellite"
         transform="rotate(60) translate(180 0)"/>
  </g>

  <!-- A nested SVG with its own coordinate system. -->

  <svg x="410" y="280"
       width="170" height="100"
       viewBox="0 0 170 100">
    <rect width="170" height="100"
          rx="5" fill="#1e293b"/>

    <path d="M15 80 L45 25 L75 65 L105 15 L145 40"
          fill="none"
          stroke="#34d399"
          stroke-width="2"/>

    <text x="85" y="95"
          text-anchor="middle"
          class="label">Nested viewport</text>
  </svg>

  <text x="300" y="25"
        text-anchor="middle"
        class="label emphasis"
        aria-label="Test strokeWidth=2 and x > y">
    ORBITAL SIMULATION
  </text>

  <text x="15" y="380" class="label">
    A &lt; B &amp; C &gt; D
  </text>

  <text x="15" y="395" class="label">
    Literal expression: {radius * Math.cos(theta)}
  </text>
</svg>
```

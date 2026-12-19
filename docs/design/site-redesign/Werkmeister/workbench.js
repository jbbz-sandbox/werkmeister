/* An orthographic assembly drawing. All dimensions below use the model's own units. */
(() => {
  "use strict";

  function mount() {
    const canvas = document.getElementById("workbench-art");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const W = 540, H = 390;
    const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let openness = 1;
    let destination = 1;
    let frame = 0;
    let originY = 0;
    let narrow = false;
    let darkMetal;

    // Every colour is a mix of the site tokens (SW-1500), so the model follows day and night:
    // n(t) runs from --w9r-ink (0) to --w9r-sheet (1); o(t) from --w9r-hot toward ink (t > 0) or sheet (t < 0).
    let tokens;
    function readTokens() {
      const css = getComputedStyle(document.documentElement);
      const channels = (name) => {
        const hex = css.getPropertyValue(name).trim().replace(/^#/, "");
        const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
        return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
      };
      tokens = { ink: channels("--w9r-ink"), sheet: channels("--w9r-sheet"), hot: channels("--w9r-hot") };
    }
    function mix(a, b, t, alpha = 1) {
      const k = Math.min(1, Math.max(0, t));
      const channels = a.map((v, i) => Math.round(v + (b[i] - v) * k));
      if (alpha < 1) channels.push(Math.round(Math.max(0, alpha) * 255));
      return "#" + channels.map((v) => v.toString(16).padStart(2, "0")).join("");
    }
    const n = (t, alpha) => mix(tokens.ink, tokens.sheet, t, alpha);
    const o = (t, alpha) => (t >= 0 ? mix(tokens.hot, tokens.ink, t, alpha) : mix(tokens.hot, tokens.sheet, -t, alpha));

    function point(x, y, z) {
      return [242 + 1.04 * x - 0.84 * y, originY + 0.443 * x + 0.544 * y - z];
    }

    function outline(points, close = true) {
      ctx.beginPath();
      ctx.moveTo(...points[0]);
      for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
      if (close) ctx.closePath();
    }

    function shape(points, fill, stroke, width = 0.8) {
      outline(points);
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
    }

    function line(points, color, width = 1) {
      outline(points, false);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    }

    function gradient(x1, y1, x2, y2, stops) {
      const grad = ctx.createLinearGradient(x1, y1, x2, y2);
      for (const [position, color] of stops) grad.addColorStop(position, color);
      return grad;
    }

    function beveled(x, y, w, h, corner = 4) {
      return [
        [x + corner, y], [x + w - corner, y], [x + w, y + corner],
        [x + w, y + h - corner], [x + w - corner, y + h], [x + corner, y + h],
        [x, y + h - corner], [x, y + corner],
      ];
    }

    function slab(plan, bottom, height, material) {
      const top = bottom + height;
      for (let i = 0; i < plan.length; i++) {
        const a = plan[i], b = plan[(i + 1) % plan.length];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        if (dy * 0.85 - dx <= 0) continue;
        const sideColor = dy < Math.abs(dx) * 0.3 ? material.front : dx > -Math.abs(dy) * 0.3 ? material.side : material.bevel;
        shape([point(...a, top), point(...b, top), point(...b, bottom), point(...a, bottom)], sideColor, material.edge, 0.65);
      }
      shape(plan.map(([x,y]) => point(x, y, top)), material.top, material.edge, 0.8);
    }

    function onTop(z, draw) {
      ctx.save();
      ctx.transform(1.04, 0.443, -0.84, 0.544, ...point(0, 0, z));
      draw();
      ctx.restore();
    }

    function frontFace(y, z, draw) {
      ctx.save();
      ctx.transform(1.04, 0.443, 0, 1, ...point(0, y, z));
      draw();
      ctx.restore();
    }

    function rightFace(x, y, z, draw) {
      ctx.save();
      ctx.transform(0.84, -0.544, 0, 1, ...point(x, y, z));
      draw();
      ctx.restore();
    }

    function dot(x, y, r, fill, stroke, width = 1) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
    }

    function bolt(x, y, radius = 2.6, dark = false) {
      dot(x, y, radius + 0.7, dark ? n(0.04) : n(0.26));
      dot(x, y - 0.35, radius, dark ? n(0.31) : n(0.86), dark ? n(0) : n(0.44), 0.65);
      line([[x - radius * 0.55, y + 0.5], [x + radius * 0.55, y - 0.5]], dark ? n(0) : n(0.19), 0.9);
    }

    function topBolts(x, y, dark) {
      for (const px of [-x, x]) for (const py of [-y, y]) bolt(px, py, 2.5, dark);
    }

    function softShadow(x, y, rx, ry, opacity) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(rx, ry);
      const shadow = ctx.createRadialGradient(0, 0, 0.02, 0, 0, 1);
      shadow.addColorStop(0, n(0, opacity));
      shadow.addColorStop(0.48, n(0, opacity * 0.65));
      shadow.addColorStop(1, n(0, 0));
      ctx.fillStyle = shadow;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }

    const board = beveled(-108, -71, 216, 142, 8);
    const body = beveled(-105, -69, 210, 138, 7);
    const inner = beveled(-99, -63, 198, 126, 8);

    function base() {
      for (const [x, y] of [[-82,-49],[80,-49],[-82,49],[80,49]]) {
        slab(beveled(x - 11, y - 8, 22, 16, 4), -1, 7, darkMetal);
      }
      slab(body, 5, 3, darkMetal);
      const shell = {
        top:gradient(120, 235, 310, 329, [[0,n(1)],[0.62,n(0.87)],[1,n(0.79)]]),
        front:n(0.77), side:n(0.57), bevel:n(0.7), edge:n(0.36)
      };
      slab(board, 8, 12, shell);
      frontFace(71, 20, () => {
        line([[-97,9],[97,9]], n(0.61), 0.65);
        for (let x = -90; x <= -27; x += 4.7) {
          line([[x,3],[x,7.8]], n(0.44), 1.2);
          line([[x+1.3,3],[x+1.3,7.8]], n(0.87), 0.8);
        }
        ctx.fillStyle = n(0.12); ctx.fillRect(52, 3.2, 29, 3.8);
        for (const x of [46, 86]) dot(x, 5.1, 1.2, n(0.22));
      });
      rightFace(108, 71, 20, () => {
        for (let x = 23; x < 108; x += 6) {
          ctx.fillStyle = n(0.42); ctx.fillRect(x, 3, 2.1, 5.6);
        }
      });
      onTop(20.15, () => {
        shape(beveled(-91,-55,182,110,4),n(0.69),n(0.47),0.8);
        shape(beveled(-87,-51,174,102,4),n(0.76),n(0.86),0.7);
        for (let i=0; i<8; i++) {
          const y = -40 + i * 4.2;
          line([[-79,y],[-57+i,y],[-34+i,-17+i*4.2],[25,-17+i*4.2],[41, i*4.2], [76,i*4.2]],n(0.5),0.9);
          dot(-79,y,1.35,n(0.37));
          dot(76,i*4.2,1.1,n(0.39));
        }
        for (let i=0; i<6; i++) {
          line([[-65+i*4.6,44],[-65+i*4.6,34],[-44+i*4.6,13],[-24+i*4.6,13]],n(0.44),1);
          dot(-65+i*4.6,44,1.45,n(0.48));
        }
        topBolts(99,61,false);
        for(let i=0; i<10; i++) {
          ctx.fillStyle = i%3 === 0 ? n(0.31) : n(0.48);
          ctx.fillRect(19+i*5.4,39,2.6,6);
        }
      });
      slab(beveled(-23,-18,52,37,3),20.2,5.5,darkMetal);
      onTop(25.7, () => {
        line([[-15,4],[1,4],[9,-4],[19,-4]],n(0.78),1.4);
        for(const [x,y] of [[-15,4],[0,4],[19,-4]]) dot(x,y,1.9,n(0.78));
      });
    }

    function services(z) {
      slab(inner,z-2.6,3,darkMetal);
      const shell = {
        top:gradient(125,130,362,267,[[0,n(0.37)],[0.58,n(0.24)],[1,n(0.17)]]),
        front:n(0.14),side:n(0.04),bevel:n(0.09),edge:n(0)
      };
      slab(body,z,15,shell);
      frontFace(69,z+15, () => {
        for(let x=-92;x<=24;x+=4.8) {
          ctx.fillStyle=n(0);ctx.fillRect(x,3,2.4,8.7);
          ctx.fillStyle=n(0.28);ctx.fillRect(x+2.4,3,0.7,8.7);
        }
        for(let i=0;i<3;i++) {
          ctx.fillStyle=n(0);ctx.fillRect(47+i*14,3.8,9.8,6.9);
          ctx.fillStyle=n(0.59);ctx.fillRect(47.6+i*14,4.4,8.6,1.15);
          ctx.fillStyle=n(0.29);ctx.fillRect(47.6+i*14,9.4,8.6,0.9);
        }
      });
      rightFace(105,69,z+15, () => {
        for (let i=0;i<18;i++) {
          ctx.fillStyle=n(0);ctx.fillRect(14+i*5,3.6,2.4,7.9);
          ctx.fillStyle=n(0.26);ctx.fillRect(16+i*5,3.6,.6,7.9);
        }
      });
      onTop(z+15, () => {
        shape(beveled(-92,-55,184,110,4),n(0.06),n(0.47),0.8);
        for(let i=0;i<8;i++) line([[47+i*4,-47],[47+i*4,36]],n(0.32),0.55);
        topBolts(96,60,true);
      });
      const fins = { top:n(0.61), front:n(0.28), side:n(0.12), bevel:n(0.39), edge:n(0.19) };
      for (const x of [-77,-20,37]) {
        slab(beveled(x,-41,45,82,2.6),z+15,2.3,darkMetal);
        for(let y=-37;y<38;y+=5.6) {
          slab(beveled(x+2,y,41,1.8,0.7),z+17.3,6.6,fins);
        }
      }
    }

    function session(z) {
      slab(inner,z-3.5,4,darkMetal);
      const housing = {
        top:gradient(133,60,363,232,[[0,o(-0.26)],[0.3,o(-0.11)],[0.69,o(0)],[1,o(0.04)]]),
        front:o(0.13),side:o(0.41),bevel:o(0.29),edge:o(0.51)
      };
      slab(body,z,14,housing);
      frontFace(69,z+14,() => {
        line([[-96,1.1],[97,1.1]],o(-0.35),0.85);
        line([[-95,12.2],[96,12.2]],o(0.37),0.6);
        for(let i=0;i<13;i++) {
          ctx.fillStyle=o(0.58);ctx.fillRect(-86+i*4.1,4,1.6,5.7);
        }
        ctx.fillStyle=o(0.57);ctx.fillRect(39,4,31,3.4);
        ctx.fillStyle=o(-0.66);ctx.fillRect(40,4.5,21,1.8);
        for(const x of [81,87,93]) dot(x,5.4,1.35,o(0.73));
      });
      rightFace(105,69,z+14,() => {
        for(let i=0;i<16;i++) {
          ctx.fillStyle=o(0.65);ctx.fillRect(13+i*5.8,3.7,2.2,6.8);
          ctx.fillStyle=o(0.11);ctx.fillRect(15.1+i*5.8,3.7,0.7,6.8);
        }
      });
      onTop(z+14.1,() => {
        shape(beveled(-101,-64.8,202,129.6,6),null,o(-0.4),0.75);
        shape(beveled(-90,-52,180,104,5),null,o(0.28),0.8);
        shape(beveled(-88.8,-50.9,177.5,101.7,4.5),null,o(-0.33),0.75);
        // Recessed console window with a beveled perimeter and antiglare glass.
        shape(beveled(-76,-36,98,63,5),o(0.4),o(-0.28),1);
        shape(beveled(-73.7,-33.5,93.6,57.8,3.3),n(0.04),o(0.65),1.15);
        shape(beveled(-70.3,-30.5,87,51.7,2.3),
          gradient(-67,-29,12,24,[[0,n(0.12)],[0.5,n(0.02)],[1,n(0)]]),n(0.38),0.65);
        ctx.save();
        outline(beveled(-69,-30,85,51,2.3));
        ctx.clip();
        for (let y=-29;y<22;y+=2.3) line([[-71,y],[20,y]],n(0.8,0.038),0.6);
        ctx.restore();
        line([[-56,-17],[-43,-6],[-56,5]],n(0.96),4);
        line([[-41,6],[-27,6]],o(-0.24),3.5);
        for(let i=0;i<3;i++) {
          ctx.fillStyle=i === 0 ? n(0.62) : n(0.31);
          ctx.fillRect(-12,-14 + i*7, i === 1 ? 16 : 21,1.7);
        }
        for(let i=0;i<7;i++) {
          const x=34+i*6.4;
          shape(beveled(x,-32,2.4,56,1.1),o(0.43),null);
          line([[x+2.7,-30],[x+2.7,22]],o(-0.39),0.8);
        }
        ctx.fillStyle=o(0.61);
        for (let i=0;i<4;i++) ctx.fillRect(-72+i*5.2,37,2.5,2.1);
        line([[-43,38],[65,38]],o(0.51,0.55),0.75);
        topBolts(95,58,true);
      });
    }

    function leader(anchor, y, label) {
      const x = 428, elbow = 414;
      const [ax,ay] = anchor;
      line([[ax,ay],[ax+8,ay],[elbow,y],[x-5,y]],n(0.45),0.85);
      dot(ax,ay,2.25,n(1),n(0.37),0.85);
      ctx.fillStyle=n(0.14);
      ctx.font = (narrow ? "bold 12.5px " : "11.5px ") + "Menlo, monospace";
      ctx.textAlign="left";
      ctx.textBaseline="middle";
      ctx.fillText(label,x,y);
    }

    function redraw() {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const width = Math.round(rect.width * dpr), height = Math.round(rect.height * dpr);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      narrow = rect.width < 430;
      darkMetal = { top:n(0.2), front:n(0.07), side:n(0), bevel:n(0.12), edge:n(0) };
      ctx.setTransform(1,0,0,1,0,0);
      ctx.clearRect(0,0,width,height);
      const scale = Math.min(width/W, height/H);
      ctx.setTransform(scale,0,0,scale,(width-W*scale)/2,(height-H*scale)/2);
      ctx.lineJoin = "round"; ctx.lineCap = "round";
      originY = 255 - (1-openness)*27;
      const middleZ = 27 + 50 * openness;
      const topZ = 52 + 94 * openness;

      softShadow(244,originY+40,164,44,0.2);
      softShadow(254,originY+32,121,27,0.15);
      base();
      if(openness > 0.025) {
        ctx.save();
        ctx.setLineDash([2.7,4.8]);
        for(const [x,y] of [[-95,-58],[95,-58],[-95,58],[95,58]]) {
          line([point(x,y,21),point(x,y,middleZ-3)],n(0.28,openness*0.55),0.85);
        }
        ctx.restore();
      }
      services(middleZ);
      if(openness > 0.025) {
        ctx.save();
        ctx.setLineDash([2.7,4.8]);
        for(const [x,y] of [[-95,-58],[95,-58],[-95,58],[95,58]]) {
          line([point(x,y,middleZ+18),point(x,y,topZ-4)],n(0.28,openness*0.55),0.85);
        }
        ctx.restore();
      }
      session(topZ);
      leader(point(101,-24,topZ+8), 64 + (1-openness)*46, "Agent session");
      leader(point(106,-24,middleZ+7), 171 + (1-openness)*2, "Services");
      leader(point(109,-22,14), 281 - (1-openness)*61, "Git worktree");
    }

    canvas.addEventListener("werk-view",event => {
      if (typeof event.detail?.exploded !== "boolean") return;
      destination = event.detail.exploded ? 1 : 0;
      cancelAnimationFrame(frame);
      const start = openness, startedAt = performance.now();
      if (motionPreference.matches) { openness = destination; redraw(); return; }
      function animate(now) {
        const t = Math.min(1,(now-startedAt)/640);
        const ease = t*t*(3-2*t);
        openness = start+(destination-start)*ease;
        redraw();
        if(t < 1) frame = requestAnimationFrame(animate);
      }
      frame = requestAnimationFrame(animate);
    });
    readTokens();
    // A `.dark` toggle on <html> swaps the tokens: read them again and repaint.
    new MutationObserver(() => { readTokens(); redraw(); })
      .observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(redraw).observe(canvas);
    else window.addEventListener("resize",redraw);
    redraw();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded",mount,{once:true});
  else mount();
})();

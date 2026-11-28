"""Arma las piezas con ángulos dados y genera la hoja de comparación."""
import json, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

D = sys.argv[1]
OUT = sys.argv[2]
info = json.load(open(f"{D}/piezas.json"))
W, H = 965, 1200
FONDO = (29, 41, 53, 255)

def pieza(nombre, clave):
    im = Image.open(f"{D}/{nombre}.png").convert("RGBA")
    lienzo = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    p = info[clave]
    lienzo.paste(im, (p["x"], p["y"]))
    return lienzo

cuerpo = pieza("cuerpo", "cuerpo")
ante = pieza("brazo-derecho", "antebrazo")
mano = pieza("mano-derecha", "mano")
bi = pieza("brazo-izquierdo", "brazo_i")
aro = pieza("aro-hombro", "aro")
P = info["pivotes"]

def rot(im, ang, c):
    # CSS rotate(+) = horario en pantalla; PIL rotate(+) = antihorario
    return im.rotate(-ang, resample=Image.BICUBIC, center=tuple(c))

def armar(brazo=0.0, muneca=0.0, izq=0.0):
    out = Image.new("RGBA", (W, H), FONDO)
    out.alpha_composite(cuerpo)
    out.alpha_composite(rot(bi, izq, P["hombro_i"]))
    grupo = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    grupo.alpha_composite(ante)
    grupo.alpha_composite(rot(mano, muneca, P["codo"]))
    out.alpha_composite(rot(grupo, brazo, P["hombro_d"]))
    out.alpha_composite(aro)
    return out

orig = Image.new("RGBA", (W, H), FONDO)
orig.alpha_composite(Image.open(f"{D}/_original.png").convert("RGBA"))
reposo = armar()
diff = np.abs(np.array(orig).astype(int) - np.array(reposo).astype(int))[:, :, :3].max(axis=2)
ys,xs=np.nonzero(diff>8); print("zona", xs.min() if len(xs) else 0, ys.min() if len(xs) else 0, xs.max() if len(xs) else 0, ys.max() if len(xs) else 0)
Image.fromarray((np.clip(diff*5,0,255)).astype(np.uint8)).save(f"{OUT}/diff.png")
print("diferencia reposo: max", diff.max(), "media", round(diff.mean(), 3), "px>8:", int((diff > 8).sum()))

cuadros = [
    ("Original", orig),
    ("Piezas en reposo", reposo),
    ("Saludo 1: brazo arriba", armar(17, -15)),
    ("Saludo 2", armar(17, 15)),
    ("Saludo 3", armar(17, -6)),
    ("Celebrar", armar(10, 8, -9)),
]
esc = 0.42
tw, th = int(W * esc), int(H * esc)
hoja = Image.new("RGB", (tw * 3 + 40, (th + 40) * 2 + 10), (15, 20, 28))
d = ImageDraw.Draw(hoja)
try:
    f = ImageFont.truetype("arial.ttf", 20)
except Exception:
    f = None
for i, (t, im) in enumerate(cuadros):
    x = 10 + (i % 3) * (tw + 10); y = 10 + (i // 3) * (th + 40)
    hoja.paste(im.convert("RGB").resize((tw, th), Image.LANCZOS), (x, y + 30))
    d.text((x, y + 4), t, fill=(230, 230, 230), font=f)
hoja.save(f"{OUT}/comparacion.png")

# Acercamientos de las uniones (hombro y muñeca) en los cuadros extremos
zoom = Image.new("RGB", (4 * 400 + 50, 2 * 330 + 30), (15, 20, 28))
for i, (b, m, iz) in enumerate([(0, 0, 0), (17, -15, 0), (17, 15, 0), (10, 8, -9)]):
    im = armar(b, m, iz).convert("RGB")
    zoom.paste(im.crop((200, 380, 600, 710)), (10 + i * 410, 10))
    zoom.paste(im.crop((600, 520, 965, 850)).resize((400, 330)), (10 + i * 410, 350))
zoom.save(f"{OUT}/uniones.png")

"""Separa la mascota en piezas para animación cutout.

Coordenadas en píxeles del marco web (965x1200). Se trabaja a 2x y se reduce.
Salida: piezas recortadas (PNG + WebP) y un JSON con posición y pivotes.
"""
import json, math, sys, os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ORIG = r"G:\Mi unidad\IDENTIDAD DE MARCA ATOM\MASCOTA.png"
OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)
W, H = 965, 1200
K = 2  # escala de trabajo
base = Image.open(ORIG).crop((163, 1155, 3116, 4824)).resize((W * K, H * K), Image.LANCZOS)
B = np.array(base).astype(np.float32)
alpha = B[:, :, 3] / 255.0
yy, xx = np.mgrid[0 : H * K, 0 : W * K] / K  # coordenadas web

def poly_mask(pts):
    m = Image.new("L", (W * K, H * K), 0)
    ImageDraw.Draw(m).polygon([(x * K, y * K) for x, y in pts], fill=255)
    return np.array(m) > 127

def disco(c, r):
    return (xx - c[0]) ** 2 + (yy - c[1]) ** 2 <= r * r

# ---------------- Brazo derecho (mano abierta, a la izquierda) ----------------
HOMBRO_D = (466, 560)
R_HOMBRO = 60     # dentro del aro cian: queda en el cuerpo
R_BOLA_D = 63     # articulación oscura justo alrededor del disco del hombro
brazo_d = poly_mask([
    (0, 300), (215, 300), (245, 425), (300, 440), (350, 457), (400, 469),
    (420, 472), (445, 474), (470, 477), (492, 482), HOMBRO_D, (440, 603), (423, 609), (418, 650),
    (400, 740), (0, 740),
]) | disco(HOMBRO_D, R_HOMBRO)  # el disco del hombro viaja con el brazo

# Mano + puño claro: todo lo que está a la izquierda del borde del puño.
# Gira desde el CODO (donde el puño se une a la manga oscura).
CODO = (352, 556)
mano = brazo_d & poly_mask([
    (0, 300), (340, 300), (340, 468), (345, 474), (350, 480), (368, 490),
    (376, 500), (391, 520), (397, 540), (400, 560), (399, 580), (391, 600),
    (386, 610), (380, 620), (376, 630), (362, 640), (348, 650), (330, 660),
    (330, 760), (0, 760),
])
antebrazo = brazo_d & ~mano  # manga oscura + disco del hombro

# ---------------- Brazo izquierdo (puño, a la derecha) ----------------
HOMBRO_I = (722, 712)
R_BOLA_I = 48
brazo_i = poly_mask([
    (735, 560), (965, 560), (965, 830), (745, 830), (722, 780),
    (717, 745), (716, 690), (718, 650), (730, 630),
])

COLOR_ART = np.array([6, 8, 22], np.float32)  # tono de las articulaciones

def capa(mask_bool, src=B):
    """Capa RGBA con la máscara binaria (a 2x) aplicada al alfa original."""
    out = src.copy()
    out[:, :, 3] = src[:, :, 3] * mask_bool
    return out

def articulacion(region, centro, r):
    """Relleno oscuro con leve volumen (más claro arriba-izquierda)."""
    out = np.zeros_like(B)
    d = np.sqrt((xx - centro[0]) ** 2 + (yy - centro[1]) ** 2) / r
    luz = np.clip(1 - d, 0, 1) * 10
    for i in range(3):
        out[:, :, i] = COLOR_ART[i] + luz
    m = region & disco(centro, r) & (alpha > 0.995)  # solo donde el brazo es opaco: en reposo queda oculto
    # borde suave del disco para que el contorno de la bola no se vea pixelado
    borde = np.clip((r - d * r) * K / 2, 0, 1)
    out[:, :, 3] = 255 * m * borde
    return out

def sobre(a, b):
    """a sobre b (premultiplicado)."""
    aa = a[:, :, 3:4] / 255; ba = b[:, :, 3:4] / 255
    oa = aa + ba * (1 - aa)
    rgb = (a[:, :, :3] * aa + b[:, :, :3] * ba * (1 - aa)) / np.maximum(oa, 1e-6)
    return np.concatenate([rgb, oa * 255], axis=2)

def dilatar(m, px):
    im = Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(px * 2 * K + 1))
    return np.array(im) > 127

# Cuerpo: original sin brazos. Debajo de cada brazo: una franja de píxeles
# originales junto a los cortes internos (para que en reposo no haya línea)
# y la bola oscura de la articulación.
# Aro cian del hombro: va DELANTE del brazo (la manga entra en el aro), así
# el borde del corte queda escondido bajo el aro al girar.
ang = (np.degrees(np.arctan2(yy - HOMBRO_D[1], xx - HOMBRO_D[0])) + 360) % 360
rr = np.sqrt((xx - HOMBRO_D[0]) ** 2 + (yy - HOMBRO_D[1]) ** 2)
# banda anular (aro + su brillo) con bordes suavizados
def rampa(v, a, b): return np.clip((v - a) / (b - a), 0, 1)
ang_d = np.where(ang < 180, ang + 360, ang)  # 262..445 continuo
aro_suave = (rampa(rr, 60, 64) * (1 - rampa(rr, 96, 100))
             * rampa(ang_d, 258, 268) * (1 - rampa(ang_d, 440, 450)))
frente = B.copy(); frente[:, :, 3] = B[:, :, 3] * aro_suave

quitar = brazo_d | brazo_i
cuerpo_m = ~quitar
franja = dilatar(cuerpo_m, 2) & quitar  # 2 px web de solape
cuerpo = capa(cuerpo_m | franja)
cuerpo = sobre(cuerpo, articulacion(brazo_d, HOMBRO_D, R_BOLA_D))
cuerpo = sobre(cuerpo, articulacion(brazo_i, HOMBRO_I, R_BOLA_I))

# Manga: se prolonga por debajo del puño copiando su propia columna de
# píxeles junto al borde (x=404), para que al girar el puño asome manga y no
# un hueco. En reposo queda oculta bajo el puño (solo donde el puño es opaco).
XC = 404
col = B[:, XC * K, :]
lum_col = col[:, 0] * 0.3 + col[:, 1] * 0.59 + col[:, 2] * 0.11
manga_fila = (col[:, 3] > 250) & (lum_col < 90)
ext_m = mano & (alpha > 0.5) & (xx >= CODO[0] - 75) & (xx < XC) & manga_fila[:, None]
ext = np.zeros_like(B); ext[:] = col[:, None, :]; ext[:, :, 3] = 255 * ext_m
antebrazo_c = sobre(capa(antebrazo), ext)
mano_c = capa(mano)
brazo_i_c = capa(brazo_i)

def guardar(nombre, arr, pad=4):
    im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA").resize((W, H), Image.LANCZOS)
    a = np.array(im)[:, :, 3]
    ys, xs = np.nonzero(a > 0)
    x0, y0 = max(xs.min() - pad, 0), max(ys.min() - pad, 0)
    x1, y1 = min(xs.max() + pad + 1, W), min(ys.max() + pad + 1, H)
    c = im.crop((x0, y0, x1, y1))
    c.save(f"{OUT}/{nombre}.png", optimize=True)
    c.save(f"{OUT}/{nombre}.webp", quality=88, method=6, alpha_quality=100)
    return {"x": int(x0), "y": int(y0), "w": int(x1 - x0), "h": int(y1 - y0)}

info = {
    "cuerpo": guardar("cuerpo", cuerpo),
    "aro": guardar("aro-hombro", frente),
    "antebrazo": guardar("brazo-derecho", antebrazo_c),
    "mano": guardar("mano-derecha", mano_c),
    "brazo_i": guardar("brazo-izquierdo", brazo_i_c),
    "pivotes": {"hombro_d": HOMBRO_D, "codo": CODO, "hombro_i": HOMBRO_I},
}
json.dump(info, open(f"{OUT}/piezas.json", "w"), indent=1)
Image.fromarray(np.clip(B, 0, 255).astype(np.uint8)).resize((W, H), Image.LANCZOS).save(f"{OUT}/_original.png")
print(json.dumps(info))

ov = np.array(base.resize((W, H), Image.LANCZOS)).astype(np.float32)
def red(m): return np.array(Image.fromarray((m*255).astype(np.uint8)).resize((W,H)))>127
for m,c in [(red(antebrazo),(255,0,0)),(red(mano),(0,255,0)),(red(brazo_i),(255,255,0))]:
    ov[m,:3]=ov[m,:3]*0.5+np.array(c)*0.5
Image.fromarray(ov.astype(np.uint8)).save(f"{OUT}/_mascaras.png")

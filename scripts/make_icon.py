"""Рисует значок приложения: клавиши, фетр и две ноты в цветах рук."""
from pathlib import Path
from PIL import Image, ImageDraw

S = 1024
im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(im)
d.rounded_rectangle((32, 32, S - 32, S - 32), 200, fill="#17181c")
d.rounded_rectangle((180, 130, 320, 440), 44, fill="#74b4ff")
d.rounded_rectangle((442, 230, 582, 440), 44, fill="#3ddc84")
d.rounded_rectangle((704, 130, 844, 330), 44, fill="#f2b14c")
d.rectangle((120, 490, 904, 520), fill="#8d2033")
for i in range(3):
    x = 120 + i * 262
    d.rounded_rectangle((x + 5, 520, x + 257, 890), 26, fill="#f3ede0")
    d.rectangle((x + 5, 520, x + 257, 570), fill="#f3ede0")
for x in (382, 644):
    d.rounded_rectangle((x - 78, 520, x + 78, 735), 20, fill="#08080a")
    d.rectangle((x - 78, 520, x + 78, 560), fill="#08080a")
out = Path(__file__).resolve().parent.parent
(out / "build").mkdir(exist_ok=True)
im.resize((512, 512), Image.LANCZOS).save(out / "public" / "icon.png")
im.save(out / "build" / "icon.ico", sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])

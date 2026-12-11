# /// script
# dependencies = ["pillow"]
# ///
"""Generate the Redline toolbar icons (public/icons/{16,32,48,128}.png)."""
from PIL import Image, ImageDraw

for size in (16, 32, 48, 128):
    s = size * 4  # supersample
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=s // 5, fill=(200, 30, 45, 255))
    # three "text lines", the middle one struck through in white
    w = max(4, s // 14)
    for i, y in enumerate((0.30, 0.50, 0.70)):
        x2 = 0.80 if i != 2 else 0.60
        d.rounded_rectangle([s * 0.2, s * y - w, s * x2, s * y + w], radius=w, fill=(255, 255, 255, 170))
    d.line([s * 0.14, s * 0.62, s * 0.86, s * 0.38], fill=(255, 255, 255, 255), width=w * 2)
    im.resize((size, size), Image.LANCZOS).save(f"public/icons/{size}.png")
print("icons written")

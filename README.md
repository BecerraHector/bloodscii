# bloodscii

See images in your terminal as colored ASCII art, with characters matched by shape, not just brightness. Written in [Blood](https://blood-lang.org).

![A skull with red eyes opening and closing its jaw, drawn with colored ASCII characters](docs/skull.gif)

It plays animated GIFs and shows still images:

![A sunset over mountains drawn with colored ASCII characters](docs/demo.png)

## Get started

You need [Blood](https://blood-lang.org) and Clang 16 or newer. The project pins Blood 0.0.28, because the language is pre-alpha and still changes a lot.

```sh
git clone https://github.com/BecerraHector/bloodscii.git
cd bloodscii
blood build bloodscii.main -o ./bloodscii
./bloodscii examples/skull.gif
```

The skull loops until you press Ctrl+C.

## Usage

```sh
./bloodscii photo.jpg              # fit the terminal
./bloodscii -w 120 a.png b.webp    # fixed width, several images
./bloodscii --color never logo.png # plain text
./bloodscii cat.gif                # play an animation, Ctrl+C to stop
./bloodscii --still cat.gif        # only its first frame
```

- **Formats:** PNG, JPEG, WebP, GIF, BMP, TIFF, QOI, PPM and TGA.
- **Animated GIFs:** play in a terminal, with the file's own speed and loop count. Many GIFs loop forever, so press Ctrl+C to stop. In a pipe they show their first frame. Animated WebP files always do.
- **Color:** on in a terminal and off in a pipe. Use `--color always` or `--color never` to choose.
- **Photos:** JPEG orientation from EXIF is applied, so phone photos appear upright.

It needs a terminal with 24-bit color and works best on a dark background.

## How it works

Most converters turn brightness into a character, which blurs edges. bloodscii also compares shapes:

1. The image is resized so each character cell covers a 4x8 grid of samples.
2. Flat cells pick a character by brightness.
3. Cells with contrast also favor the character whose ink pattern is closest, so a diagonal edge becomes `/`.
4. The character takes the average color of its cell, brightened a little because most of a cell stays dark.

The character shapes are measured from JetBrains Mono. To use another font (needs Python and Pillow):

```sh
python3 tools/glyphs.py YourFont.ttf > glyphs.blood
```

## Development

| File | Contents |
|---|---|
| `main.blood` | Command line, terminal size and errors |
| `ascii.blood` | Resizing, character matching and color |
| `animation.blood` | GIF playback |
| `exif.blood` | Photo orientation |
| `glyphs.blood` | Generated character shapes |

Run `blood check` and `blood test` after a change.

## License

[MIT](LICENSE)

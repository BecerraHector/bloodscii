# bloodscii

See images in your terminal as colored ASCII art, with characters matched by shape, not just brightness. Written in [Blood](https://blood-lang.org).

![A skull with red eyes opening and closing its jaw, drawn with colored ASCII characters](docs/skull.gif)

It plays animated GIFs and shows still images. It runs in the terminal, and in the browser at [becerrahector.github.io/bloodscii](https://becerrahector.github.io/bloodscii/), where your images never leave your device.

![A sunset over mountains drawn with colored ASCII characters](docs/demo.png)

## Get started

On Linux (x86-64 or arm64), download the program and move it to a folder in your `PATH`:

```sh
curl -fsSL "https://github.com/BecerraHector/bloodscii/releases/latest/download/bloodscii-linux-$(uname -m).tar.gz" | tar -xz
mkdir -p ~/.local/bin && mv bloodscii/bloodscii ~/.local/bin/
bloodscii photo.jpg
```

It needs glibc 2.34 or newer: Ubuntu 22.04, Debian 12, RHEL 9, Fedora 35 or later. On other systems, use [the web page](https://becerrahector.github.io/bloodscii/) or build it.

### Build it

You need [Blood](https://blood-lang.org) and Clang 16 or newer. The project pins Blood 0.0.28, because the language is pre-alpha and still changes a lot.

```sh
git clone https://github.com/BecerraHector/bloodscii.git
cd bloodscii
blood build bloodscii.main -o ./bloodscii
./bloodscii examples/skull.gif
```

The skull loops until you press Ctrl+C.

The examples below assume `bloodscii` is in your `PATH`. Otherwise, write `./bloodscii`.

## Usage

```sh
bloodscii photo.jpg              # fit the terminal
bloodscii -w 120 a.png b.webp    # fixed width, several images
bloodscii --color never logo.png # plain text
bloodscii cat.gif                # play an animation, Ctrl+C to stop
bloodscii --still cat.gif        # only its first frame
bloodscii --palette amber photo.jpg  # one color, like an old screen
bloodscii --text "Ana" photo.jpg     # draw with a name
bloodscii --chars digits photo.jpg
bloodscii --style braille photo.jpg  # finer detail, drawn with dots
bloodscii --brightness 40 --contrast 20 night.jpg
bloodscii --light photo.jpg      # for a light background
```

- **Formats:** PNG, JPEG, WebP, GIF, BMP, TIFF, QOI, PPM and TGA.
- **Animated GIFs:** play in a terminal, with the file's own speed and loop count. Many GIFs loop forever, so press Ctrl+C to stop. In a pipe they show their first frame. Animated WebP files always do.
- **Color:** on in a terminal and off in a pipe. Use `--color always` or `--color never` to choose.
- **Characters:** `--chars digits`, `--chars letters` or `--chars ' .:#'` limit which characters are used, still matched by shape. `--text` repeats a text in order, so color shows the picture. Accents are removed, because the output is ASCII.
- **Braille:** `--style braille` draws with dots, eight per character, for finer detail. It can't be combined with `--chars` or `--text`, and your terminal's font needs the braille characters; most terminals fill them in when it doesn't.
- **Palettes:** `--palette green`, `amber` or `sepia` draw in one color. `--palette terminal` uses the 16 colors of your terminal's theme.
- **Photos:** JPEG orientation from EXIF is applied, so phone photos appear upright.

It needs a terminal with 24-bit color. On a light background, add `--light`.

## How it works

Most converters turn brightness into a character, which blurs edges. bloodscii also compares shapes:

1. The image is resized so each character cell covers a 4x8 grid of samples.
2. Flat cells pick a character by brightness.
3. Cells with contrast also favor the character whose ink pattern is closest, so a diagonal edge becomes `/`.
4. The character takes the average color of its cell, brightened a little because most of a cell stays dark.

With `--style braille`, each character is a grid of 2x4 dots instead. A dot is on when its part of the image is brighter than a threshold that varies in a fixed 4x4 pattern, so shades become more or fewer dots, and animations don't flicker.

The character shapes are measured from JetBrains Mono. To use another font (needs Python and Pillow):

```sh
python3 tools/glyphs.py YourFont.ttf > glyphs.blood
```

## The web page

The page uses the same Blood code as the terminal version, compiled to WebAssembly. JavaScript only handles the controls and the drawing. Animated GIFs can be saved as animated ASCII GIFs. Camera shows you live: pause to save a picture, or record up to 10 seconds as an ASCII GIF. The video never leaves your browser. Brightness, contrast, characters (braille too) and a light background are under Adjust. To build and open it (needs `wasm-ld`, from the package `lld`):

```sh
./tools/build-web.sh
python3 -m http.server -d dist
```

The page includes the JetBrains Mono font under the [SIL Open Font License](web/JetBrainsMono-OFL.txt).

## Development

| File | Contents |
|---|---|
| `main.blood` | Command line, terminal size and errors |
| `ascii.blood` | Resizing, character matching and color |
| `animation.blood` | GIF playback |
| `recording.blood` | Draws an animation or the live camera as an ASCII GIF |
| `gif.blood` | GIF writer |
| `palette.blood` | Choice of the 255 colors in a saved GIF |
| `web.blood` | Functions exported to the web page |
| `web/` | The page itself |
| `exif.blood` | Photo orientation |
| `charset.blood` | Choice of characters, including braille |
| `tint.blood` | Color palettes |
| `theme.blood` | Colors of saved pictures |
| `glyphs.blood` | Generated character shapes |

Run `blood check` and `blood test` after a change.

To publish a release, set the same version in `package.blood` and `main.blood`, then push a tag such as `v0.1.0`.

## License

[MIT](LICENSE)

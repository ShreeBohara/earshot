# Instrument Sans

The product's one typeface, served from our own files so that a build needs no network. It is a variable font with two axes: weight (400 to 700) and width (75 to 100). `OFL.txt` is its licence, the SIL Open Font License 1.1.

| File | Letters | Loaded |
|---|---|---|
| `instrument-sans-basic.woff2` | English letters, digits, and punctuation | Up front, by `apps/web/app/fonts.ts` and Storybook |
| `instrument-sans-accents.woff2` | The rest of Latin-1, such as é, ñ, and ü | When a page shows one of them |
| `instrument-sans-extended.woff2` | Latin Extended, such as ł, č, and ş | When a page shows one of them |

The two that load on demand are declared in `../styles/globals.css`. Kerning is more than half of what a file weighs, which is why the letters most pages never show sit in files of their own.

They come from `@fontsource-variable/instrument-sans` 5.3.1. The extended file is its `latin-ext` file as it is. The other two are cut from its `latin` file with [fontTools](https://github.com/fonttools/fonttools):

```sh
pyftsubset instrument-sans-latin-wdth-normal.woff2 --flavor=woff2 --name-IDs='*' \
  --layout-features=kern,liga,tnum,pnum,locl,ccmp,mark,mkmk \
  --unicodes=U+0020-007E,U+00A0,U+00A3,U+00A9,U+00B7,U+00D7,U+2013,U+2014,U+2018,U+2019,U+201C,U+201D,U+2022,U+2026,U+202F,U+20AC,U+2122,U+2191,U+2193,U+2212 \
  --output-file=instrument-sans-basic.woff2
pyftsubset instrument-sans-latin-wdth-normal.woff2 --flavor=woff2 --name-IDs='*' \
  --layout-features=kern,liga,tnum,pnum,locl,ccmp,mark,mkmk \
  --unicodes=U+00A1-00A2,U+00A4-00A8,U+00AA-00AC,U+00AE-00B6,U+00B8-00D6,U+00D8-00FF,U+0131,U+0152-0153 \
  --output-file=instrument-sans-accents.woff2
```

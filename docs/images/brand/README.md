# teamrig logo and icon

<img src="logo.svg" width="360" alt="teamrig logo">

**Idea:** a frame holding three tiled panes, one tall and two stacked: the sessions of a team laid out side by side
in one rig, as they run in a terminal. The tall pane is the lead, and two bridges link it to the two team panes it
runs.

**Colors** ([palette](colors.md)): purple for the rig: the frame, the lead pane and its bridges; gray for the two team
panes. The word "teamrig" matches the wordmark ([`../wordmark.svg`](../wordmark.svg)): Open Sans, "team" gray and regular, "rig" purple and bold,
drawn as paths (Open Sans 3.003, SIL Open Font License 1.1), so it looks the same on every system and needs no font.

**Plain text:** ◫ (a square split into panes)

## On light and dark

The icon at 16, 32 and 128 px, then the logo, on GitHub's light and dark backgrounds, whatever your theme:

<img src="preview-light.svg" width="720" alt="teamrig icon at 16, 32 and 128 px and logo on a light background">
<img src="preview-dark.svg" width="720" alt="teamrig icon at 16, 32 and 128 px and logo on a dark background">

The previews hold fixed colors: the light values on a light background, the dark values on a dark one, with no
color-scheme switch. Their backgrounds, `#ffffff` and `#0d1117`, are GitHub's page colors, there for the preview
only; they are not brand colors. The brand files themselves follow the viewer's system color scheme, and the light
and dark values each meet both backgrounds.

## Files

- [`logo.svg`](logo.svg): the mark beside the word, 480 x 128.
- [`icon.svg`](icon.svg): the mark alone, 64 x 64, two colors, no line thinner than 4 units; drawn on a 4-unit grid,
  so at 16 px the frame and the gaps between the panes are each one whole pixel.
- [`icon-16.svg`](icon-16.svg): the mark drawn for 16 px, its bridges twice as tall (8 units, two whole pixels), so they
  still show at that size; the previews use it for their 16 px icon.
- [`icon-mono.svg`](icon-mono.svg): the same mark in one color, every fill and stroke `currentColor`.
- [`colors.md`](colors.md): the palette.
- [`fonts/`](fonts/): Open Sans 3.003 (googlefonts/opensans at bd7e376), regular and bold, cut to printable ASCII, the
  middle dot and the ellipsis, under its [SIL Open Font License 1.1](fonts/OFL.txt). `npm run docs:images` puts both in
  every picture with sans-serif words, as a picture on a page can load no outside file.
- [`preview-light.svg`](preview-light.svg), [`preview-dark.svg`](preview-dark.svg): the pictures above.

## Social kit

The logo and icon as PNG and JPEG, at the sizes social platforms ask for, in [`social/`](social/). Each comes in the
light colors on GitHub's light page color and the dark colors on its dark one; the transparent ones are PNG only, as
JPEG has no transparency. A profile picture leaves room around the mark for platforms that crop it to a circle.

| Use | Files | Size (px) |
| --- | --- | --- |
| Profile picture (X, LinkedIn, Discord, Slack) | light: [PNG](social/teamrig-avatar-400-light.png), [JPG](social/teamrig-avatar-400-light.jpg); dark: [PNG](social/teamrig-avatar-400-dark.png), [JPG](social/teamrig-avatar-400-dark.jpg) | 400 x 400 |
| Profile picture, large (GitHub organization, app stores) | light: [PNG](social/teamrig-avatar-1024-light.png), [JPG](social/teamrig-avatar-1024-light.jpg); dark: [PNG](social/teamrig-avatar-1024-dark.png), [JPG](social/teamrig-avatar-1024-dark.jpg) | 1024 x 1024 |
| X header | light: [PNG](social/teamrig-banner-x-1500x500-light.png), [JPG](social/teamrig-banner-x-1500x500-light.jpg); dark: [PNG](social/teamrig-banner-x-1500x500-dark.png), [JPG](social/teamrig-banner-x-1500x500-dark.jpg) | 1500 x 500 |
| LinkedIn page banner | light: [PNG](social/teamrig-banner-linkedin-1584x396-light.png), [JPG](social/teamrig-banner-linkedin-1584x396-light.jpg); dark: [PNG](social/teamrig-banner-linkedin-1584x396-dark.png), [JPG](social/teamrig-banner-linkedin-1584x396-dark.jpg) | 1584 x 396 |
| Link preview (Open Graph, X card) | light: [PNG](social/teamrig-link-preview-1200x630-light.png), [JPG](social/teamrig-link-preview-1200x630-light.jpg); dark: [PNG](social/teamrig-link-preview-1200x630-dark.png), [JPG](social/teamrig-link-preview-1200x630-dark.jpg) | 1200 x 630 |
| GitHub repository social preview | light: [PNG](social/teamrig-github-social-1280x640-light.png), [JPG](social/teamrig-github-social-1280x640-light.jpg); dark: [PNG](social/teamrig-github-social-1280x640-dark.png), [JPG](social/teamrig-github-social-1280x640-dark.jpg) | 1280 x 640 |
| Logo on a solid background (slides, posts) | light: [PNG](social/teamrig-logo-1920x512-light.png), [JPG](social/teamrig-logo-1920x512-light.jpg); dark: [PNG](social/teamrig-logo-1920x512-dark.png), [JPG](social/teamrig-logo-1920x512-dark.jpg) | 1920 x 512 |
| Logo over your own background | light: [PNG](social/teamrig-logo-transparent-1920x512-light.png); dark: [PNG](social/teamrig-logo-transparent-1920x512-dark.png) | 1920 x 512 |
| Icon over your own background | light: [PNG](social/teamrig-icon-transparent-512-light.png); dark: [PNG](social/teamrig-icon-transparent-512-dark.png) | 512 x 512 |
| Icon over your own background, large | light: [PNG](social/teamrig-icon-transparent-1024-light.png); dark: [PNG](social/teamrig-icon-transparent-1024-dark.png) | 1024 x 1024 |

To redraw them after a brand file changes: `npm run docs:social` (`node tools/docs/social-kit-cli.ts [--browser <path>]`),
which draws them through Chrome, Edge or Chromium, the first one installed unless `--browser` names one.

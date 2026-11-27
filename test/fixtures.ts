/** A small podcast feed covering the fields read_feed uses. */
export const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
  <title>Animal Facts for Kids</title>
  <itunes:author>Nature Club</itunes:author>
  <description><![CDATA[<p>Short &amp; fun animal stories.</p>]]></description>
  <itunes:image href="https://example.com/show.jpg"/>
  <language>en-gb</language>
  <link>https://example.com/show</link>
  <item>
    <title>The Octopus &amp; Its Three Hearts</title>
    <guid isPermaLink="false">ep3</guid>
    <pubDate>Mon, 03 Nov 2026 07:00:00 GMT</pubDate>
    <enclosure url="https://cdn.example.com/ep3.mp3" length="9000000" type="audio/mpeg"/>
    <itunes:duration>12:30</itunes:duration>
    <itunes:season>1</itunes:season>
    <itunes:episode>3</itunes:episode>
    <description><![CDATA[<p>Why does an octopus have <b>three</b> hearts?&nbsp;Find out!</p>]]></description>
    <podcast:transcript url="https://example.com/ep3.vtt" type="text/vtt"/>
  </item>
  <item>
    <title>Season trailer</title>
    <itunes:episodeType>trailer</itunes:episodeType>
    <pubDate>Sun, 26 Oct 2026 07:00:00 GMT</pubDate>
    <enclosure url="https://cdn.example.com/trailer.mp3" length="100000" type="audio/mpeg"/>
    <itunes:duration>45</itunes:duration>
  </item>
  <item>
    <title>Turtles Travel Far</title>
    <pubDate>Mon, 27 Oct 2026 07:00:00 GMT</pubDate>
    <enclosure url="https://cdn.example.com/ep2.mp3" length="8000000" type="audio/mpeg"/>
    <itunes:duration>1:01:05</itunes:duration>
    <itunes:season>1</itunes:season>
    <itunes:episode>2</itunes:episode>
  </item>
  <item>
    <title>Hello Whales</title>
    <pubDate>Mon, 20 Oct 2026 07:00:00 GMT</pubDate>
    <enclosure url="https://cdn.example.com/ep1.mp3" type="audio/mpeg"/>
    <itunes:duration>600</itunes:duration>
    <itunes:season>1</itunes:season>
    <itunes:episode>1</itunes:episode>
    <itunes:explicit>no</itunes:explicit>
  </item>
</channel>
</rss>`;

"""The addon's server side (scripts/kick_live.py, scripts/live_addon.py), with no network:
python -I -m unittest discover -s test -p "test_*.py"
"""
import json
import os
import sys
import unittest
import urllib.error

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import kick_live  # noqa: E402
import live_addon  # noqa: E402

REC = "https://stream.kick.com/x/ivs/v1/1/ch/2026/12/6/17/58/rec/media/hls/master.m3u8"
MASTER = """#EXTM3U
#EXT-X-SESSION-DATA:DATA-ID="net.live-video.content.id",VALUE="ch"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subtitles",NAME="English",URI="subtitles/en/playlist.m3u8",LANGUAGE="en"
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="1080p60",NAME="1080p60",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=7717120,RESOLUTION=1920x1080,VIDEO="1080p60",SUBTITLES="subtitles"
1080p60/playlist.m3u8
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=230000,RESOLUTION=284x160,VIDEO="160p30",SUBTITLES="subtitles"
160p30/playlist.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1
../../elsewhere/playlist.m3u8
"""
MEDIA = """#EXTM3U
#EXT-X-TARGETDURATION:13
#EXT-X-PLAYLIST-TYPE:EVENT
#EXTINF:12.500,
0.ts
#EXTINF:12.500,
1-muted.ts
#EXT-X-ENDLIST
"""


class Rewind(unittest.TestCase):
    def setUp(self):
        self.asked = []
        self._kick_text = kick_live.kick_text
        kick_live.kick_text = lambda url: (self.asked.append(url), MASTER if url.endswith("master.m3u8") else MEDIA)[1]

    def tearDown(self):
        kick_live.kick_text = self._kick_text

    def test_master_points_renditions_here_and_drops_captions(self):
        out = kick_live.rewind_master(REC)
        self.assertIn("rewind/1080p60.m3u8", out)
        self.assertIn("rewind/160p30.m3u8", out)
        self.assertNotIn("SUBTITLES", out)
        self.assertNotIn("elsewhere", out)  # only renditions beside the master
        self.assertNotIn("1080p60/playlist.m3u8", out)

    def test_media_drops_endlist_and_points_pieces_at_kick(self):
        out = kick_live.rewind_media(REC, "160p30")
        self.assertEqual(self.asked, [REC.rsplit("/", 1)[0] + "/160p30/playlist.m3u8"])
        self.assertNotIn("ENDLIST", out)
        self.assertIn(REC.rsplit("/", 1)[0] + "/160p30/0.ts", out)
        self.assertIn(REC.rsplit("/", 1)[0] + "/160p30/1-muted.ts", out)
        self.assertIn("#EXT-X-PLAYLIST-TYPE:EVENT", out)


class Paths(unittest.TestCase):
    def test_kick_paths(self):
        m = kick_live.PATH.match
        self.assertEqual(m("/kick/destiny.m3u8").groups(), ("destiny", "m3u8", None))
        self.assertEqual(m("/kick/destiny.jpg").groups(), ("destiny", "jpg", None))
        self.assertEqual(m("/kick/destiny/rewind.m3u8").groups(), ("destiny", None, None))
        self.assertEqual(m("/kick/destiny/rewind/720p60.m3u8").groups(), ("destiny", None, "720p60"))
        for bad in ("/kick/../x.m3u8", "/kick/a b.m3u8", "/kick/destiny.png", "/kick/destiny/rewind/../x.m3u8", "/kick/" + "a" * 31 + ".m3u8"):
            self.assertIsNone(m(bad), bad)

    def test_ids(self):
        self.assertEqual(live_addon.parse_id("dgglive.twitch.HasanAbi"), ("twitch", "HasanAbi"))
        self.assertEqual(live_addon.parse_id("dgglive.destiny.live"), ("destiny", "live"))
        self.assertEqual(live_addon.parse_id("dgglive.twitch.a/b"), (None, None))
        self.assertEqual(live_addon.parse_id("dggdvr.yt.SwpVKIXdQDo"), (None, None))


EMBEDS = [{"platform": "kick", "id": "Gemzar", "title": "", "count": 9}, {"platform": "twitch", "id": "emiru", "title": "", "count": 3},
          {"platform": "linkers", "id": "pizza", "title": "Pizza's stream", "count": 2}, {"platform": "facebook", "id": "x", "title": "", "count": 1}]


class Addon(unittest.TestCase):
    def setUp(self):
        self.saved = (live_addon.embeds, kick_live.live_now, live_addon.from_pages, live_addon.http)
        live_addon.embeds = lambda: EMBEDS
        kick_live.live_now = lambda: {"live": False, "embeds": [{"channel": "gemzar", "src": REC}]}
        self.pages = []
        live_addon.from_pages = lambda path: (self.pages.append(path), b'{"catalogs": [{"type": "movie", "id": "dggdvr-streams"}]}')[1]

    def tearDown(self):
        live_addon.embeds, kick_live.live_now, live_addon.from_pages, live_addon.http = self.saved

    def test_allowed_is_destiny_the_site_and_chat(self):
        self.assertEqual(kick_live.allowed(), {"destiny", "gemzar"})
        self.assertIn("gemzar", kick_live.allowed())  # chat's Kick embeds count in lower case

    def test_manifest_has_both_parts(self):
        code, m = live_addon.addon("manifest.json", "https://h")
        self.assertEqual(code, 200)
        self.assertEqual([c["id"] for c in m["catalogs"]], ["dgglive", "dggdvr-streams"])
        self.assertEqual(m["idPrefixes"], ["dgglive", "dggdvr"])
        self.assertRegex(m["version"], r"^\d+\.\d+\.\d+$")

    def test_catalog_order_and_pictures(self):
        metas = live_addon.addon("catalog/movie/dgglive.json", "https://h")[1]["metas"]
        self.assertEqual([m["id"] for m in metas], ["dgglive.kick.Gemzar", "dgglive.twitch.emiru", "dgglive.linkers.pizza", "dgglive.facebook.x"])
        self.assertEqual(metas[0]["poster"], "https://h/kick/Gemzar.jpg")
        self.assertTrue(metas[2]["poster"].endswith("/icons/live/linkers.png"))
        self.assertIn("1 in destiny.gg chat is watching", metas[3]["description"])

    def test_now(self):
        body = live_addon.now("https://h")
        self.assertFalse(body["live"])
        self.assertEqual(body["embeds"], [{"channel": "gemzar", "src": REC}])  # live-now.json as it is
        top = body["top"]
        self.assertEqual([(t["rank"], t["platform"], t["id"]) for t in top], [(0, "kick", "Gemzar"), (1, "twitch", "emiru"), (2, "linkers", "pizza"), (3, "facebook", "x")])
        self.assertEqual(top[0]["kick"]["src"], REC)  # the watcher's recording, matched in any case
        self.assertNotIn("kick", top[1])
        self.assertEqual(top[1]["picture"], "https://h/twitch/emiru.jpg")
        self.assertEqual(top[3]["bigscreen"], "https://www.destiny.gg/bigscreen#facebook/x")

    def test_archive_is_handed_on(self):
        code, body = live_addon.addon("catalog/movie/dggdvr-streams/genre=2025&skip=100.json", "https://h")
        self.assertEqual((code, self.pages[-1]), (200, "catalog/movie/dggdvr-streams/genre=2025&skip=100.json"))
        live_addon.addon("stream/movie/dggdvr.yt.SwpVKIXdQDo.json", "https://h")
        self.assertEqual(self.pages[-1], "stream/movie/dggdvr.yt.SwpVKIXdQDo.json")
        self.assertIsNone(live_addon.addon("catalog/movie/dggdvr-streams/../../x.json", "https://h"))

    def test_streams(self):
        kick = live_addon.addon("stream/movie/dgglive.kick.Gemzar.json", "https://h")[1]["streams"]
        self.assertEqual([s.get("url") or s.get("externalUrl") for s in kick],
                         ["https://h/kick/gemzar.m3u8", "https://h/kick/gemzar/rewind.m3u8", REC, "https://www.destiny.gg/bigscreen#kick/Gemzar"])
        fb = live_addon.addon("stream/movie/dgglive.facebook.x.json", "https://h")[1]["streams"]
        self.assertEqual([s["externalUrl"] for s in fb], ["https://www.destiny.gg/bigscreen#facebook/x"])
        self.assertEqual(live_addon.addon("stream/movie/dgglive.twitch.notup.json", "https://h")[1]["streams"], [])

    def test_lookups_only_for_what_chat_has_up(self):
        live_addon.http = lambda *a, **k: self.fail("asked a platform about a stream chat doesn't have up")
        self.assertIsNone(live_addon.resolve("twitch", "xqc", "m3u8"))
        self.assertIsNone(live_addon.resolve("youtube", "emiru", "m3u8"))

    def test_linkers_featured_channel_is_not_taken_for_another(self):
        live_addon.http = lambda *a, **k: json.dumps({"channel": {"slug": "someoneelse", "state": "live",
                                                                  "playback": {"protocol": "hls", "url": "https://media/x.m3u8"}}}).encode()
        self.assertIsNone(live_addon.linkers("pizza"))
        live_addon.http = lambda *a, **k: json.dumps({"channel": {"slug": "pizza", "state": "live",
                                                                  "playback": {"protocol": "hls", "url": "https://media/x.m3u8"}}}).encode()
        self.assertEqual(live_addon.linkers("pizza")["m3u8"], "https://media/x.m3u8")

    def test_twitch_offline(self):
        def http(url, data=None, headers=None):
            if "gql" in url:
                return json.dumps({"data": {"streamPlaybackAccessToken": {"value": "{}", "signature": "s"}}}).encode()
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
        live_addon.http = http
        self.assertIsNone(live_addon.twitch("emiru"))


if __name__ == "__main__":
    unittest.main()

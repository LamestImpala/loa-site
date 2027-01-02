import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { CelestialBand, GardenWall } from "../shop-hero";

// How the owner got into vinyl, in the owner's own words. The text is
// theirs, fixed for typos and flow only: do not polish it, and do not add
// facts to it. The photos are of their own records.

export const metadata: Metadata = {
  title: "My story | Curiouser Records",
  description:
    "How one question from my wife got me from FLAC files to a turntable, and down the rabbit hole of vinyl.",
  alternates: { canonical: "/story" },
};

export default function StoryPage() {
  return (
    <>
      <CelestialBand />
      <GardenWall>
        <header className="shop-shell shop-reviews-head shop-policy-col">
          <Link className="shop-reviews-back" href="/">
            ← Back to the records
          </Link>
          <h1>My story</h1>
        </header>

        <article className="shop-shell shop-policy shop-policy-col shop-story">
          <p>
            For years, I searched for the most incredible music quality. MP3s
            just didn&rsquo;t cut it. I wanted the FLAC files, the 100 MB,
            3 minute songs, because I just thought they held better instrument
            separation and overall sound quality. And while that was true, it
            was listening to music song by song, and not per album.
          </p>

          <h2>Front to back</h2>
          <p>
            Growing up as a teen in the &rsquo;90s, a lot of the music I came
            to know and love was mainly on cassette and then CD. I remember
            being in high school, turning 16, getting my first car with a CD
            player, and how many albums I loved because I had to listen to the
            whole album through and through. I knew those albums front to
            back. As a song would end, I could hear the next song in my head
            that was about to play. I still have Case Logic books with about
            300 CDs in my garage.
          </p>
          <p>
            With digital music, there is just so much of it, and you end up
            just finding a song you like from an artist and you never give the
            rest of the album a chance.
          </p>

          <h2>That one question</h2>
          <p>
            About 4 years ago, still during the midst of the pandemic, my wife
            and I owned a mid-century style home and she asked me why I
            didn&rsquo;t have a record player. I told her digital was superior
            and there was no need for one.
          </p>
          <p>
            However, that one question got me curious, and I started down the
            rabbit hole of analog audio. I found a Fluance turntable (the
            RT-85), then realized I needed a phono preamp. I really had no idea
            how any of it worked or what all was involved. As I got my
            entry-level setup, I started learning about different cartridges
            and preamps that brought more detail to the sound.
          </p>
          <p>
            A $500 turntable seemed absolutely nuts at the time, then you had
            to have a $200 preamp just to make it work. THEN, you had to pay
            $300 for a cartridge. Are you kidding me????
          </p>
          <p>
            Anyway, when I first dropped the needle, it was over! Sitting down
            to listen to a side of a record with the physical cover in hand,
            reading the lyrics, appreciating the artwork, experiencing a record
            that was pressed in the &rsquo;70s and how the artist originally
            heard their work come to life was so intriguing to me.
          </p>
          <Image
            className="shop-story-photo"
            src="/images/story/record.webp"
            alt="The half-speed mastered Breakfast in America record with its A&M label, lying next to the printed inner sleeve with the lyrics."
            width={1600}
            height={1200}
            sizes="(max-width: 760px) 90vw, 680px"
          />

          <h2>Breakfast in America</h2>
          <p>
            For Supertramp&rsquo;s Breakfast in America, I knew the
            &ldquo;hits&rdquo; well enough, like Breakfast in America (later
            sampled by Gym Class Heroes in Cupid&rsquo;s Chokehold), The
            Logical Song, Take the Long Way Home, etc. However, I had never
            listened to the entire album front to back. I put that vinyl on and
            became a huge Supertramp fan. I then discovered their Crime of the
            Century, and it was just so amazing to discover &ldquo;new&rdquo;
            music 40+ years after it was made.
          </p>
          <div className="shop-story-pair">
            <Image
              className="shop-story-photo"
              src="/images/story/covers.webp"
              alt="Three copies of Supertramp's Breakfast in America fanned out on a table. The front copy is marked Half Speed Mastered."
              width={1600}
              height={1200}
              sizes="(max-width: 640px) 90vw, 400px"
            />
            <Image
              className="shop-story-photo"
              src="/images/story/back-cover.webp"
              alt="Back cover of Breakfast in America, with the band reading newspapers at a diner counter while a waitress pours coffee."
              width={1600}
              height={1676}
              sizes="(max-width: 640px) 90vw, 290px"
            />
          </div>
          <p>
            I also think it&rsquo;s cool how each different pressing of an
            album can sound different depending on the mastering and the
            pressing plant.
          </p>
          <p>
            Pink Floyd is obvious, but another great band where I knew Dark
            Side of the Moon and Wish You Were Here. Getting to discover The
            Wall, A Momentary Lapse of Reason, David Gilmour, and Roger Waters
            even further was a treat.
          </p>
          <p>
            Don&rsquo;t even get me started on Dire Straits, that&rsquo;s for
            another day!
          </p>

          <h2>The crates in the garage</h2>
          <p>
            My experience with vinyl when I was a kid was tedious and
            treacherous. I&rsquo;m not sure I ever experienced an actual
            working record player in my pre-teen days. Whenever I got an
            all-in-one stereo with a record player, the &ldquo;needle&rdquo;
            never worked properly (probably because I broke it, not knowing how
            it even worked).
          </p>
          <p>
            We had crates of records in my garage that I walked past every day
            and never gave a second thought to. How I wish they were still mine
            today. We gave the crates away or (cringe) threw them away, because
            they took up too much room and were too heavy to lug around. Plus,
            like we think about cassettes today, who would ever listen to them
            again now that we have CDs?
          </p>

          <h2>An instant purchase</h2>
          <p>
            Turn to today. A lot of the bands I grew to love in my teenage
            years never had vinyl pressed because of the dying format. Now
            those same bands are getting pressed, like Rhino putting
            Ween&rsquo;s albums back out on vinyl, or they just press their
            own records. Whenever I
            see a &rsquo;90s band re-press, it&rsquo;s an instant purchase for
            me. I want to hear it on my system and hold that artwork in my hand
            to relive my glory days.
          </p>

          <h2>Curiouser and curiouser</h2>
          <p>
            There is something so satisfying about grabbing a record, taking it
            out of the sleeve, cleaning it with a static brush, dropping the
            needle, sitting down and just listening to the music I love, in the
            order the artist intended.
          </p>
          <p>
            I get why it isn&rsquo;t for everyone. But if you were ever like
            me, where Spotify, Apple Music, Qobuz, Tidal, or any other
            streaming service is your go-to for one-off songs, try just popping
            an album on and listening to it all the way through. Then, imagine
            that same song playing from a tiny groove, cut by a lathe, then a
            tiny diamond that tracks that groove to produce the sounds you
            enjoy.
          </p>
          <p>
            It&rsquo;s pretty crazy when you think about the technology that
            became popular in the 1960s and &rsquo;70s, and how the quality of
            those grooves wasn&rsquo;t too far off from some of the highest
            &ldquo;quality&rdquo; files we listen to today. It gives you a
            sense of wonder and imagination as to how that was even possible
            back then.
          </p>
          <p>
            That&rsquo;s what amazes me about vinyl, and why I fell down that
            rabbit hole and became curiouser and curiouser.
          </p>

          <p className="shop-policy-end">
            <Link className="btn btn-primary" href="/">
              Browse the records
            </Link>
          </p>
        </article>
      </GardenWall>
    </>
  );
}

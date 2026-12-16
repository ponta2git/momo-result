package momo.api.usecases.queue

import scala.concurrent.duration.*

import cats.effect.IO
import cats.effect.testkit.TestControl

import momo.api.MomoCatsEffectSuite

final class WorkerWakeupSpec extends MomoCatsEffectSuite:
  test("both waiters observe a wake, including one registering just after it"):
    TestControl.executeEmbed {
      for
        state <- WorkerWakeup.create[IO]
        before <- state.await(None)
        // Virtual time advances only once the first poll is waiting.
        (early, accepted) <- IO.both(
          state.await(Some(before)).timed,
          IO.sleep(1.second) *> state.advance,
        )
        late <- state.await(Some(before)).timed
      yield
        assertEquals(accepted.boot, before.boot)
        assertEquals(accepted.counter, before.counter + 1L)
        assertEquals(early, (1.second, accepted))
        assertEquals(late, (Duration.Zero, accepted))
    }

  test("unchanged long poll returns the same cursor at 30 seconds"):
    TestControl.executeEmbed {
      for
        state <- WorkerWakeup.create[IO]
        before <- state.await(None)
        result <- state.await(Some(before)).timed
      yield assertEquals(result, (30.seconds, before))
    }

  test("an uncertain outcome or restart forces recovery even at the same counter"):
    TestControl.executeEmbed {
      for
        state <- WorkerWakeup.create[IO]
        before <- state.await(None)
        changed <- state.invalidate
        after <- state.await(Some(before)).timed
        restart <- WorkerWakeup.create[IO]
        current <- restart.await(None)
        restarted <- restart.await(Some(changed)).timed
      yield
        assertEquals(changed.counter, before.counter)
        assertNotEquals(changed.boot, before.boot)
        assertEquals(after, (Duration.Zero, changed))
        assertNotEquals(current.boot, changed.boot)
        assertEquals(restarted, (Duration.Zero, current))
    }

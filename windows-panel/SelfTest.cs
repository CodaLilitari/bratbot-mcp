namespace Bratbot;

internal sealed partial class PanelWindow
{
    private static void Require(bool ok, string message)
    {
        if (!ok) throw new InvalidOperationException(message);
    }

    // Only --view-check invokes this. Builds and self-tests stay offline.
    // Use the actual bridge and PictureBox without displaying or saving images.
    public int CheckLivePlayback()
    {
        int result = 1;
        _ = Handle;
        BeginInvoke(async () =>
        {
            try
            {
                freshness.Start();
                bridge.Open();
                await WaitUntil(() => state == "idle", "Bridge launch");
                StartView();
                long deadline = Environment.TickCount64 + 495000;
                string last = "";
                while (!Fresh)
                {
                    if (detail != last) Console.WriteLine(last = detail);
                    Require(state is not ("closed" or "error" or "setup") &&
                        Environment.TickCount64 < deadline, "Opening");
                    await Task.Delay(40);
                }
                int count = 0;
                long started = Environment.TickCount64, previous = 0;
                Size resolution = view.Image!.Size;
                long maxGap = 0, lastFrame = started;
                while (Environment.TickCount64 - started < 12000)
                {
                    Require(Fresh && state == "streaming" && view.Image?.Size == resolution, "Fresh feed");
                    Require(!left.Enabled && !right.Enabled && !confirm.Checked, "Steering interlock");
                    if (sequence > previous)
                    {
                        maxGap = Math.Max(maxGap, Environment.TickCount64 - lastFrame);
                        lastFrame = Environment.TickCount64;
                        previous = sequence;
                        count++;
                    }
                    await Task.Delay(20);
                }
                Require(count >= 6, "Frame count");
                Console.WriteLine($"Decoded {count} advancing frames at {resolution.Width}x{resolution.Height} in 12 seconds. Longest observed gap {maxGap} ms.");
                StopView();
                await WaitUntil(() => state == "idle" && view.Image == null, "Stop acknowledgement");
                Console.WriteLine("Viewer closed and panel cleared.");
                result = 0;
            }
            catch (Exception) { Console.WriteLine($"Playback check ended in {state}. {detail}"); }
            finally
            {
                freshness.Stop();
                if (!await bridge.ShutdownAsync()) result = 3;
                Application.ExitThread();
            }
        });
        Application.Run();
        return result;
    }

    private static void TestInterlocks()
    {
        using (var sight = new PanelWindow(false, true) { requested = true })
        {
            sight.OnState("idle", "Test", false);
            Require(!sight.setup.Enabled, "No camera setup in sight mode");
            sight.requested = true;
            sight.OnState("sighted", "Test", true);
            Require(sight.confirm.Enabled && !sight.left.Enabled && !sight.TryUseTurn(), "Direct consent");
            sight.confirm.Checked = true;
            Require(sight.TryUseTurn() && !sight.TryUseTurn(), "Direct latch");
            sight.OnState("idle", "Test", false);
            Require(!sight.start.Enabled && !sight.confirm.Enabled, "Direct end");
        }
        // This window is never shown. No child is opened and no commands are sent.
        using var window = new PanelWindow(false);
        window.OnState("setup", "Test", false);
        Require(window.setup.Enabled && window.start.Enabled && !window.stop.Enabled && !window.confirm.Enabled,
            "Setup allows a fresh check");
        window.ClientSize = new Size(window.D(480), window.D(450));
        Require(window.view.Bounds.Contains(window.setup.Bounds), "Setup clipped in compact view");
        window.configuring = window.requested = true;
        window.OnState("opening", "Test", false);
        window.OnState("streaming", "Test", true);
        window.OnFrame(new Bitmap(16, 9), 1, Environment.TickCount64);
        Require(!window.setup.Enabled && !window.start.Enabled && window.view.Image == null &&
            !window.confirm.Enabled, "Setup cannot stream or steer");
        window.OnState("setup", "Test", false);
        Require(window.setup.Enabled && window.start.Enabled, "Recheck after setup");
        window.requested = true;
        window.OnState("streaming", "Test", true);
        Require(!window.confirm.Enabled && !window.TryUseTurn(), "Missing frame");
        window.OnFrame(new Bitmap(16, 9), 1, Environment.TickCount64);
        Require(window.confirm.Enabled && !window.left.Enabled && !window.TryUseTurn(), "Unchecked");
        window.confirm.Checked = true;
        Require(window.left.Enabled && window.right.Enabled, "Confirmed");
        window.receivedAt -= 2001;
        window.OnFrame(new Bitmap(16, 9), 1, Environment.TickCount64);
        Require(!window.TryUseTurn(), "Stale or duplicate frame");
        window.OnState("streaming", "Test", false);
        window.OnFrame(new Bitmap(16, 9), 2, Environment.TickCount64);
        Require(!window.confirm.Enabled && !window.confirm.Checked && !window.TryUseTurn(), "Backend veto");
        Require(window.Fresh && window.status.Text.Contains("View only") && window.summary.Text == "Test",
            "View-only video and reason");
        window.OnState("streaming", "Test", true);
        window.confirm.Checked = true;
        Require(window.TryUseTurn() && !window.TryUseTurn() && !window.right.Enabled, "Single tap");
        window.OnState("stopping", "Test", false);
        window.OnFrame(new Bitmap(16, 9), 3, Environment.TickCount64);
        Require(window.view.Image == null && !window.start.Enabled && !window.stop.Enabled && !window.setup.Enabled &&
            !window.confirm.Enabled, "Stop locks all controls and discards late video");
        window.OnState("idle", "Test", false);
        window.requested = true;
        window.OnState("streaming", "Test", true);
        window.OnFrame(new Bitmap(16, 9), 3, Environment.TickCount64);
        Require(!window.confirm.Enabled && !window.TryUseTurn(), "Session latch");
    }

    private async Task WaitUntil(Func<bool> ready, string step)
    {
        long deadline = Environment.TickCount64 + 8000;
        while (!ready())
        {
            Require(state is not ("error" or "closed") && Environment.TickCount64 < deadline, step);
            await Task.Delay(35);
        }
    }

    private void TestRendering()
    {
        using var surface = new Bitmap(ClientSize.Width, ClientSize.Height);
        using (var g = Graphics.FromImage(surface))
        {
            g.Clear(Base);
            OnPaint(new PaintEventArgs(g, ClientRectangle));
        }
        Require(Math.Abs(view.Width * 9 - view.Height * 16) < 16, "Frame aspect ratio");
        foreach (Control control in Controls)
        {
            Require(ClientRectangle.Contains(control.Bounds), "Clipped control");
            control.DrawToBitmap(surface, control.Bounds);
        }
        if (view.Image != null)
        {
            HashSet<int> colors = [];
            for (int y = view.Top; y < view.Bottom; y += 12)
                for (int x = view.Left; x < view.Right; x += 12)
                    colors.Add(surface.GetPixel(x, y).ToArgb());
            Require(colors.Count > 8, "Demo did not render");
        }
    }

    public int RunSelfTest(bool includeBridge)
    {
        int result = 1;
        _ = Handle;
        BeginInvoke(async () =>
        {
            try
            {
                TestInterlocks();
                Size initial = ClientSize;
                ClientSize = new Size(D(570), D(620));
                TestRendering();
                ClientSize = initial;
                TestRendering();
                if (includeBridge && demo)
                {
                    freshness.Start();
                    bridge.Open();
                    await WaitUntil(() => state == "idle", "Bridge launch");
                    Require(start.Enabled && !stop.Enabled && !setup.Enabled, "Initial demo buttons");
                    StartView();
                    await WaitUntil(() => state == "streaming" && Fresh, "First frame");
                    long first = sequence;
                    Image? previous = view.Image;
                    TestRendering();
                    await WaitUntil(() => sequence > first && Fresh, "Second frame");
                    Require(view.Image != previous && !confirm.Enabled && !left.Enabled && !right.Enabled, "Demo guard");
                    TestRendering();
                    StopView();
                    Require(view.Image == null && !stop.Enabled, "Frame cleanup");
                    await WaitUntil(() => state == "idle" && start.Enabled, "Stop acknowledgement");
                }
                result = 0;
            }
            catch (Exception e) { Console.Error.WriteLine(e); }
            finally
            {
                freshness.Stop();
                if (!await bridge.ShutdownAsync()) result = 3;
                Application.ExitThread();
            }
        });
        Application.Run();
        return result;
    }
}

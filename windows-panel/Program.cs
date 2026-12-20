namespace Bratbot;

internal static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        if (args.Any(arg => arg is not ("--self-test" or "--demo" or "--live" or "--in-sight" or "--view-check"))) return 2;
        bool demo = args.Contains("--demo");
        if (args.Count(arg => arg != "--self-test") > 1) return 2;
        ApplicationConfiguration.Initialize();
        if (args.Contains("--view-check"))
        {
            if (args.Length != 1) return 2;
            using var liveTest = new PanelWindow(false);
            return liveTest.CheckLivePlayback();
        }
        if (args.Contains("--self-test"))
        {
            // A test can only launch the simulated bridge, even if --live is specified.
            using var test = new PanelWindow(true);
            return test.RunSelfTest(demo);
        }
        using var window = new PanelWindow(demo, args.Contains("--in-sight"));
        Application.Run(window);
        return 0;
    }
}

internal sealed partial class PanelWindow : Form
{
    private readonly bool demo;
    private readonly bool inSight;
    private readonly Bridge bridge;
    private readonly System.Windows.Forms.Timer freshness = new() { Interval = 100 };
    private string state = "connecting", detail = "Starting the local bridge…";
    private long sequence, receivedAt;
    private bool advertised, requested, configuring, used, stopping, closing, shutdownComplete;

    public PanelWindow(bool demo, bool inSight=false)
    {
        this.demo = demo;
        this.inSight = inSight;
        bridge = new Bridge(demo, inSight, this, OnState, OnFrame);
        ConfigureLayout();
        if (inSight)
        {
            start.Text = "Arm one tap";
            stop.Text = "Cancel";
            confirm.Text = "I see Bratbot and the floor is clear";
        }
        start.Click += (_, _) => StartView();
        setup.Click += (_, _) => SetUpCamera();
        stop.Click += (_, _) => StopView();
        confirm.CheckedChanged += (_, _) => UpdateControls();
        left.Click += (_, _) => Turn("left");
        right.Click += (_, _) => Turn("right");
        freshness.Tick += (_, _) =>
        {
            if (view.Image != null && !Fresh) { ClearImage(); UpdateControls(); }
        };
        UpdateControls();
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        freshness.Start();
        try { bridge.Open(); }
        catch (Exception) { OnState("closed", "Could not start the local bridge. Check Node.js and reopen Bratbot.", false); }
    }

    private bool Fresh => view.Image != null && Environment.TickCount64 - receivedAt < 2000;
    private bool CanStart => !closing && !stopping && !requested && !(inSight && used) &&
        state is "idle" or "error" or "setup";
    private bool CanSetUp => !demo && !inSight && CanStart;
    private bool SafeToConfirm => !demo && requested && !configuring && advertised && !used && !closing && !stopping &&
        (inSight ? state == "sighted" : state == "streaming" && Fresh);

    private void SetUpCamera()
    {
        if (!CanSetUp) return;
        configuring = requested = true;
        OnState("opening", "Opening Home Assistant for camera setup…", false);
        bridge.Send("setup");
    }

    private void StartView()
    {
        if (!CanStart) return;
        requested = true;
        sequence = 0;
        OnState("opening", "Waiting for video…", false);
        bridge.Send("start");
    }

    private void StopView()
    {
        if (closing || stopping || !requested) return;
        OnState("stopping", "Waiting for the bridge to stop…", false);
        bridge.Send("stop");
    }

    private void Turn(string op)
    {
        if (TryUseTurn()) bridge.Send(op);
    }

    private bool TryUseTurn()
    {
        if (!SafeToConfirm || !confirm.Checked) return false;
        used = true; // Consume the single tap before writing. Never retry a motion command.
        UpdateControls();
        return true;
    }

    private void OnState(string value, string text, bool canTurn)
    {
        if (closing) return;
        if (value is not ("idle" or "setup" or "opening" or "streaming" or "sighted" or "turning" or "stopping" or "error" or "closed")
            || (value == "sighted" && !inSight) || (value == "setup" && (demo || inSight)))
            (value, text) = ("closed", "Unrecognized bridge state. Reopen Bratbot.");
        if (value is "idle" or "setup" or "error" or "closed" or "stopping")
        {
            requested = configuring = false;
            stopping = value == "stopping";
            ClearImage();
        }
        else if (!requested || (configuring && value != "opening")) return;
        state = value;
        detail = text;
        advertised = canTurn;
        UpdateControls();
    }

    private void OnFrame(Bitmap image, long seq, long received)
    {
        if (!requested || configuring || inSight || closing || stopping || seq <= sequence || Environment.TickCount64 - received >= 2000)
        {
            image.Dispose();
            return;
        }
        if (!Fresh) confirm.Checked = false;
        sequence = seq;
        receivedAt = received;
        Image? previous = view.Image;
        view.Image = image;
        previous?.Dispose();
        UpdateControls();
    }

    private void ClearImage()
    {
        Image? old = view.Image;
        view.Image = null;
        old?.Dispose();
    }

    private void UpdateControls()
    {
        start.Enabled = CanStart;
        setup.Enabled = CanSetUp;
        setup.Visible = CanSetUp;
        stop.Enabled = !closing && !stopping && requested;
        confirm.Enabled = SafeToConfirm;
        if (!confirm.Enabled) confirm.Checked = false;
        left.Enabled = right.Enabled = confirm.Enabled && confirm.Checked;
        bool paused = state == "streaming" && sequence > 0 && !Fresh;
        bool viewOnly = state == "streaming" && !demo && !advertised;
        string headline = closing ? "Closing" : stopping ? "Stopping" : paused ? "Feed paused" : state switch
        {
            "idle" => "Ready", "setup" => "Camera setup", "opening" when configuring => "Opening setup",
            "opening" => "Connecting", "streaming" when !Fresh => "Waiting for video",
            "streaming" when viewOnly => "Live video • View only",
            "streaming" => demo ? "Simulated video" : "Live video", "turning" => "Checking tap",
            "sighted" => "In sight • 30 seconds",
            "error" => "View unavailable", "closed" => "Disconnected", _ => "Starting"
        };
        status.Text = headline;
        status.ForeColor = paused || state is "error" or "closed" or "setup" ? Amber :
            Fresh && state == "streaming" && !demo ? Mint : Ink;
        summary.Text = closing ? "Waiting for the bridge to shut down…" :
            paused ? "Waiting for a fresh frame. Steering is locked." :
            viewOnly && string.IsNullOrWhiteSpace(detail) ? "Steering is unavailable for this feed." : detail;
        allowance.Text = demo ? "Disabled in demo" : used ? "Turn used" :
            viewOnly ? "Steering unavailable" : !inSight && !SafeToConfirm ? "Locked" : "One tap per session";
        view.SetCaption(inSight ? "Direct observation only  •  Camera off" :
            headline == "Ready" ? demo ? "Simulation ready" : "Camera off" : headline, CanSetUp);
    }

    protected override async void OnFormClosing(FormClosingEventArgs e)
    {
        if (!shutdownComplete)
        {
            e.Cancel = true;
            if (closing) return;
            closing = true;
            freshness.Stop();
            ClearImage();
            UpdateControls();
            await Task.Yield();
            bool stopped = await bridge.ShutdownAsync();
            if (!stopped && !demo)
                MessageBox.Show(this, inSight
                    ? "Bratbot could not confirm that control stopped. Check the robot before leaving."
                    : "Bratbot could not confirm that the camera stopped. Check Live View in Home Assistant and end it if it is still running.",
                    "Bratbot • Stop unconfirmed", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            shutdownComplete = true;
            Close();
            return;
        }
        base.OnFormClosing(e);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !IsDisposed)
        {
            freshness.Dispose();
            ClearImage();
            foreach (Font owned in fonts) owned.Dispose();
        }
        base.Dispose(disposing);
    }
}

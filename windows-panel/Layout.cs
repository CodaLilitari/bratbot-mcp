using System.Drawing.Drawing2D;

namespace Bratbot;

internal sealed partial class PanelWindow
{
    private static readonly Color Base = Color.FromArgb(13, 18, 24);
    private static readonly Color Card = Color.FromArgb(24, 31, 40);
    private static readonly Color Line = Color.FromArgb(48, 61, 73);
    private static readonly Color Ink = Color.FromArgb(238, 244, 248);
    private static readonly Color Muted = Color.FromArgb(173, 189, 201);
    private static readonly Color Mint = Color.FromArgb(99, 231, 192);
    private static readonly Color Amber = Color.FromArgb(255, 198, 107);
    private readonly Font[] fonts = [new("Segoe UI", 10), new("Segoe UI", 11, FontStyle.Bold),
        new("Segoe UI", 17, FontStyle.Bold), new("Segoe UI", 9, FontStyle.Bold)];
    private readonly VideoBox view = new();
    private readonly Label status = new(), summary = new(), steering = new(), allowance = new();
    private readonly SafetyCheck confirm = new() { Text = "I’m nearby and the floor is clear", TabIndex = 3 };
    private readonly TapButton start = new("Start live view", 0, "▶"), stop = new("Stop viewing", 2, "■"),
        left = new("Turn left", 4, "↶"), right = new("Turn right", 5, "↷");
    private readonly TapButton setup = new("Set up camera", 1)
    {
        AccessibleDescription = "Open Home Assistant to link Bratbot’s account and enter the camera PIN. Then choose Start live view.",
        BackColor = VideoBox.Background,
        Visible = false
    };
    private int footer;
    private bool stacked;

    private int D(int dip) => (int)Math.Round(dip * DeviceDpi / 96.0);

    private void ConfigureLayout()
    {
        SuspendLayout();
        Text = demo ? "Bratbot • X1 OMNI • Simulation" : "Bratbot • X1 OMNI";
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.None;
        BackColor = Base;
        ForeColor = Ink;
        Font = fonts[0];
        DoubleBuffered = true;
        ResizeRedraw = true;
        MinimumSize = SizeFromClientSize(new Size(D(480), D(450)));
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        int h = Math.Min(D(820), (int)(area.Height * 0.84));
        ClientSize = new Size(Math.Min((int)(area.Width * 0.9), Math.Max(D(758), (h - D(244)) * 16 / 9 + D(48))), h);
        Controls.AddRange([setup, view, status, summary, steering, allowance, confirm, start, stop, left, right]);
        foreach (Control c in new Control[] { status, summary, steering, allowance, confirm }) c.BackColor = Card;
        foreach (Label label in new[] { status, summary, steering, allowance })
        {
            label.AutoEllipsis = true;
            label.UseMnemonic = false;
            label.TextAlign = ContentAlignment.MiddleLeft;
        }
        status.Font = steering.Font = view.Font = fonts[1];
        steering.Text = "Steering";
        allowance.Font = fonts[3];
        allowance.TextAlign = ContentAlignment.MiddleRight;
        allowance.ForeColor = summary.ForeColor = Muted;
        confirm.FlatStyle = FlatStyle.Standard;
        confirm.UseVisualStyleBackColor = false;
        ResumeLayout(true);
    }

    protected override void OnLayout(LayoutEventArgs e)
    {
        base.OnLayout(e);
        if (Controls.Count < 11) return;
        int w = ClientSize.Width, h = ClientSize.Height;
        stacked = w < D(744);
        footer = h - D(stacked ? 254 : 158);
        int pad = D(24), gap = D(10);
        int col = stacked ? w - pad * 2 : w / 2 - pad * 2;
        int x = stacked ? pad : w / 2 + pad, y = footer + D(stacked ? 128 : 15);
        int btn = (col - gap) / 2;
        int viewWidth = Math.Min(w - pad * 2, Math.Max(0, (footer - D(82)) * 16 / 9));
        int viewHeight = viewWidth * 9 / 16;
        view.SetBounds((w - viewWidth) / 2, D(64) + (footer - D(82) - viewHeight) / 2, viewWidth, viewHeight);
        int setupWidth = Math.Clamp(viewWidth - D(12), 1, D(174));
        setup.SetBounds(view.Left + (viewWidth - setupWidth) / 2,
            view.Top + viewHeight / 2 + D(view.RoomForHelp ? 22 : 1), setupWidth, D(38));
        status.SetBounds(pad, footer + D(stacked ? 6 : 15), col, D(25));
        summary.SetBounds(pad, status.Bottom, col, D(stacked ? 36 : 46));
        int buttonY = footer + D(stacked ? 73 : 94);
        start.SetBounds(pad, buttonY, btn, D(43));
        stop.SetBounds(start.Right + gap, buttonY, btn, D(43));
        steering.SetBounds(x, y, D(110), D(25));
        allowance.SetBounds(steering.Right, y, col - D(110), D(25));
        confirm.SetBounds(x, steering.Bottom, col, D(stacked ? 35 : 46));
        left.SetBounds(x, stacked ? y + D(65) : buttonY, btn, D(43));
        right.SetBounds(left.Right + gap, left.Top, btn, D(43));
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        int w = ClientSize.Width;
        using var card = new SolidBrush(Card);
        using var border = new Pen(Line);
        g.FillRectangle(card, 0, footer, w, Height - footer);
        g.DrawLine(border, 0, footer, w, footer);
        if (!stacked) g.DrawLine(border, w / 2, footer + D(20), w / 2, ClientSize.Height - D(20));
        using var logo = new Pen(Mint, D(3)) { StartCap = LineCap.Round, EndCap = LineCap.Round };
        g.DrawArc(logo, D(26), D(18), D(28), D(28), -54, 288);
        g.DrawLine(logo, D(36), D(30), D(36), D(34));
        g.DrawLine(logo, D(44), D(30), D(44), D(34));
        const TextFormatFlags middle = TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine;
        TextRenderer.DrawText(g, "Bratbot", fonts[2], new Rectangle(D(63), 0, D(105), D(64)), Ink, middle);
        TextRenderer.DrawText(g, "X1 OMNI", fonts[3], new Rectangle(D(166), 0, D(100), D(64)), Muted, middle);
        Rectangle tag = new(w - D(174), D(17), D(150), D(30));
        Color tint = demo || inSight ? Amber : Mint;
        using var badge = new SolidBrush(Color.FromArgb(26, tint));
        g.FillRoundedRectangle(badge, tag, new Size(D(15), D(15)));
        TextRenderer.DrawText(g, demo ? "SIMULATED FEED" : inSight ? "IN SIGHT ONLY" : "ROBOT CAMERA", fonts[3], tag,
            tint, middle | TextFormatFlags.HorizontalCenter);
        if (view.Width > 0) g.DrawRectangle(border, Rectangle.Inflate(view.Bounds, 1, 1));
    }

    private sealed class VideoBox : PictureBox
    {
        public static readonly Color Background = Color.FromArgb(6, 10, 15);
        private string caption = "";
        private bool offerSetup;
        public bool RoomForHelp => Width >= DeviceDpi * 460 / 96 && Height >= DeviceDpi * 184 / 96;

        public void SetCaption(string value, bool showSetup)
        {
            if (value == caption && showSetup == offerSetup) return;
            caption = value;
            offerSetup = showSetup;
            AccessibleDescription = value;
            Invalidate();
        }

        public VideoBox()
        {
            BackColor = Background;
            SizeMode = PictureBoxSizeMode.Zoom;
            AccessibleName = "Camera view";
            ResizeRedraw = true;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            if (Image != null) return;
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            int d = Math.Max(2, DeviceDpi / 16), cx = Width / 2, cy = Height / 2;
            const TextFormatFlags centered = TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter |
                TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis;
            if (offerSetup)
            {
                if (RoomForHelp)
                    TextRenderer.DrawText(g, "Set up your account and PIN in Home Assistant, then start live view.",
                        Parent!.Font, new Rectangle(0, cy - 2*d, Width, 4*d), Muted, centered);
                cy -= RoomForHelp ? 5*d : 3*d;
            }
            if (Height >= d * (offerSetup ? 34 : 16))
            {
                if (offerSetup) cy -= 4*d;
                using var accent = new Pen(Muted, Math.Max(1, d / 3f));
                g.DrawRoundedRectangle(accent, new Rectangle(cx - 3*d, cy - 6*d, 6*d, 5*d), new Size(d, d));
                g.DrawLines(accent, new Point[] { new(cx + 3*d, cy - 4*d), new(cx + 5*d, cy - 5*d),
                    new(cx + 5*d, cy - 2*d), new(cx + 3*d, cy - 3*d) });
                cy += 4*d;
            }
            TextRenderer.DrawText(g, caption, Font, new Rectangle(0, cy - 3*d, Width, 6*d),
                offerSetup ? Ink : Muted, centered);
        }
    }

    // The standard disabled checkbox text can be almost black on dark backgrounds.
    private sealed class SafetyCheck : CheckBox
    {
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            int d = Math.Max(1, DeviceDpi / 48);
            int y = Height / 2 - 4*d;
            using var stroke = new Pen(Enabled ? Mint : Muted, d);
            g.DrawRoundedRectangle(stroke, new Rectangle(d, y, 8*d, 8*d), new Size(d, d));
            if (Checked)
                g.DrawLines(stroke, new Point[] { new(3*d, y + 4*d), new(5*d, y + 6*d), new(8*d, y + 2*d) });
            TextRenderer.DrawText(g, Text, Font, new Rectangle(12*d, 0, Width - 12*d, Height),
                Enabled ? Ink : Muted, TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
            if (Focused && ShowFocusCues) ControlPaint.DrawFocusRectangle(g, ClientRectangle, Ink, Card);
        }
    }

    private sealed class TapButton : Button
    {
        private readonly bool primary;
        private readonly string prefix;
        public TapButton(string label, int index, string? icon = null)
        {
            Text = label;
            TabIndex = index;
            primary = index == 0;
            prefix = icon == null ? "" : icon + "  ";
            FlatStyle = FlatStyle.Flat;
            FlatAppearance.BorderSize = 0;
            BackColor = Card;
            Cursor = Cursors.Hand;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            bool hover = Enabled && ClientRectangle.Contains(PointToClient(Cursor.Position));
            Color fill = !Enabled ? Color.FromArgb(34, 43, 54) : primary ?
                hover ? Color.FromArgb(138, 249, 217) : Mint : hover ? Color.FromArgb(61, 78, 95) : Line;
            Color text = !Enabled ? Color.FromArgb(135, 150, 166) : primary ? Base : Ink;
            int r = DeviceDpi / 12;
            using var b = new SolidBrush(fill);
            g.FillRoundedRectangle(b, ClientRectangle, new Size(r, r));
            if (Focused && ShowFocusCues)
            {
                using var focus = new Pen(text, 2);
                g.DrawRoundedRectangle(focus, Rectangle.Inflate(ClientRectangle, -3, -3), new Size(r, r));
            }
            TextRenderer.DrawText(g, prefix + Text, Font, ClientRectangle, text, TextFormatFlags.HorizontalCenter |
                TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
        }
    }
}

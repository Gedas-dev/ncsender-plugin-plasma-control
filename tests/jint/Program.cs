// Runs plugin/commands.js in Jint, the engine ncSender runs plugins in, with
// ncSender's 100 MB allocation limit, on the largest programs the plugin
// still reads. Fails if any call goes over the limit or changes the program.
// Usage: dotnet run -c Release --project tests/jint
using System.Diagnostics;
using System.Text.RegularExpressions;
using Jint;
using Jint.Native;
using Jint.Runtime.Interop;

var root = AppContext.GetData("PluginRoot") as string ?? FindRoot();
var src = File.ReadAllText(Path.Combine(root, "plugin", "commands.js"));
src = Regex.Replace(src, @"^export\s*\{[^}]*\}\s*;?\s*$", "", RegexOptions.Multiline);
int failed = 0;

string Program(string kind, int lines)
{
    var l = new List<string>();
    switch (kind)
    {
        case "arcs": l.Add("M3"); for (int i = 0; l.Count < lines - 1; i++) l.Add($"G2 X{100 + i % 50}.4567 Y{200 + i % 70}.5678 I-12.3456 J7.8901 F1234.5"); l.Add("M5"); break;
        case "round": l.Add("G21 G90"); l.Add("G0 X112.3456 Y207.8901"); l.Add("M3"); for (int i = 0; l.Count < lines - 2; i++) { l.Add("G2 X87.6544 Y192.1099 I-12.3456 J-7.8901 F1234.5"); l.Add("G2 X112.3456 Y207.8901 I12.3456 J7.8901 F1234.5"); } l.Add("M5"); break;
        case "short": l.Add("M3"); l.Add("G1 F2000"); for (int i = 0; l.Count < lines - 1; i++) l.Add("X" + (i % 9)); l.Add("M5"); break;
        default: l.Add("G21 G90"); for (int i = 0; l.Count < lines - 6; i++) l.AddRange(new[] { $"G0 X{i} Y5", "M3", $"G1 X{i + 1} Y5 F2000", $"G2 X{i + 1} Y7 I0 J1", $"G1 X{i} Y7", "M5" }); break;
    }
    return string.Join("\n", l);
}

void Case(string name, string text, long maxMs = 10000, string tool = "plasma")
{
    var engine = new Engine(o => { o.LimitMemory(100_000_000); o.Strict(false); });
    string? stored = null;
    engine.Execute("var pluginContext = {};");
    var ctx = engine.GetValue("pluginContext").AsObject();
    var storage = new JsObject(engine);
    storage.Set("get", new ClrFunction(engine, "get", (_, _) => stored is null ? JsValue.Null : new Jint.Native.Json.JsonParser(engine).Parse(stored)));
    storage.Set("set", new ClrFunction(engine, "set", (_, a) => { stored = new Jint.Native.Json.JsonSerializer(engine).Serialize(a[0]).AsString(); return JsBoolean.True; }));
    ctx.Set("storage", storage);
    engine.Execute(src);
    engine.SetValue("__t", text);
    var lines = text.Split('\n').Length;
    var half = new JsNumber(0.5);
    engine.SetValue("__ls", engine.Intrinsics.Array.Construct(Enumerable.Repeat((JsValue)half, lines).ToArray()));
    engine.Execute("pluginContext.getProgram = function(){ return { text: __t, lineSec: __ls, stamp: '1' }; }; pluginContext.getServerState = function(){ return { machineStatus: 'Idle', jobStatus: 'completed', line: 0 }; };");
    try
    {
        var sw = Stopwatch.StartNew();
        var same = engine.Evaluate("onGcodeProgramLoad(__t, { filename: 'big.nc' }, buildInitialConfig({ tool: '" + tool + "' })) === __t").AsBoolean();
        var t1 = sw.ElapsedMilliseconds; sw.Restart();
        engine.Evaluate("onAfterJobEnd({})");
        var t2 = sw.ElapsedMilliseconds; sw.Restart();
        var ok = engine.Evaluate("onRequest({ action: 'check', sMax: 1000 }).ok").AsBoolean();
        var t3 = sw.ElapsedMilliseconds;
        sw.Restart();
        // A dry-run copy has no line limit of its own; a program over the
        // limits above is only tried up to 4 MB.
        var dry = text.Length > 4000000 || engine.Evaluate("onRequest({ action: 'dryRun' }).ok").AsBoolean();
        var t4 = sw.ElapsedMilliseconds;
        var pass = same && ok && dry && t1 <= maxMs && t2 <= maxMs && t3 <= maxMs && t4 <= 10000;
        if (!pass) failed++;
        Console.WriteLine($"{(pass ? "ok  " : "FAIL")} {name} ({tool}): {lines} lines, load {t1} ms, job end {t2} ms, window check {t3} ms, dry run {t4} ms");
    }
    catch (Exception e)
    {
        failed++;
        Console.WriteLine($"FAIL {name}: {e.GetType().Name}: {e.Message}");
    }
}

Case("ordinary program at the line limit", Program("mix", 40000));
Case("long arc lines at the line limit", Program("arcs", 40000));
Case("arcs that are right at the line limit", Program("round", 40000));
Case("short lines at the line limit", Program("short", 40000));
Case("just over the line limit (not read, and quickly)", Program("arcs", 40010), 300);
Case("a million short lines (not read, and quickly)", Program("short", 1000000), 300);
Case("a small program", Program("mix", 200));
Case("ordinary program at the line limit", Program("mix", 40000), 10000, "laser");
Case("long arc lines at the line limit", Program("arcs", 40000), 10000, "laser");
Case("arcs that are right at the line limit", Program("round", 40000), 10000, "laser");
Case("short lines at the line limit", Program("short", 40000), 10000, "laser");
Case("a million short lines (not read, and quickly)", Program("short", 1000000), 300, "laser");
// Written by tests/cam.test.cjs: 2,000 holes with arc leads, micro-joints and cooling points.
var made = Path.Combine(root, "tests", "jint", "made-program.nc");
if (File.Exists(made)) Case("a program made on the Program page (2,000 holes)", File.ReadAllText(made), 10000, "laser");
else { Console.WriteLine("FAIL made-program.nc is missing: run node tests/cam.test.cjs first"); failed++; }
Console.WriteLine(failed == 0 ? "\nall Jint checks passed" : $"\n{failed} Jint checks failed");
return failed == 0 ? 0 : 1;

static string FindRoot()
{
    var d = new DirectoryInfo(AppContext.BaseDirectory);
    while (d is not null && !File.Exists(Path.Combine(d.FullName, "plugin", "commands.js"))) d = d.Parent;
    return d?.FullName ?? throw new Exception("plugin/commands.js not found");
}

import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.*;
import ghidra.program.model.listing.*;
import ghidra.program.model.address.*;
import ghidra.program.model.symbol.*;
import ghidra.program.model.data.*;
import java.io.*;
import java.util.*;

public class DumpInteresting extends GhidraScript {
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String outPath = args.length > 0 ? args[0] : "ghidra_interesting.txt";
        String[] keys = new String[] {
            "safetyCheck", "review_cancelled", "Task stopped for safety", "Checking this action for safety",
            "Action blocked by auto-review", "Send approval for this action immediately", "computer.safety.started",
            "computer.safety.finished", "approvalFailed", "safetyBlocked", "inspection_pending", "confirm MILLISECONDS",
            "https+skydive-v1://chatgpt.com/realtime/sd", "backend-api/wham/usage", "backend-api/tbo/primary",
            "skydive/feedback/complete", "SKYDIVE_SETTINGS_SOCKET", "SKYDIVE_SETTINGS_TOKEN" , "SKYDIVE_HELPER",
            "Clear permanent memory", "Clear shared memory", "permanent memory", "history_items", "CREATE TABLE context_inputs",
            "CREATE TABLE history_items", "Expected a Skydive app command", "Use moveX,Y", "Use scrollDY",
            "computer.commands", "computer.command.results", "computer.input.nack", "session.created", "SystemPrompt",
            "Could not read your ChatGPT credentials", "Sign in with ChatGPT",
            "Sending command feedback", "SkydiveAccessAuthorizer"
        };
        PrintWriter out = new PrintWriter(new OutputStreamWriter(new FileOutputStream(outPath), "UTF-8"));
        PrintWriter inv = new PrintWriter(new OutputStreamWriter(new FileOutputStream(outPath + ".functions.tsv"), "UTF-8"));
        LinkedHashMap<Function, String> hits = new LinkedHashMap<>();
        FunctionManager fm = currentProgram.getFunctionManager();
        int nfunc = 0;
        for (Function f : fm.getFunctions(true)) {
            nfunc++;
            String name = f.getName();
            inv.println(f.getEntryPoint() + "\t" + f.getBody().getNumAddresses() + "\t" + name);
            if (name.toLowerCase().contains("skydive") || name.toLowerCase().contains("safety") || name.toLowerCase().contains("review")) {
                hits.put(f, "name:" + name);
            }
        }
        inv.close();
        out.println("FUNCTION_COUNT\t" + nfunc);
        Listing listing = currentProgram.getListing();
        DataIterator di = listing.getDefinedData(true);
        int stringsSeen = 0;
        while (di.hasNext()) {
            Data d = di.next();
            Object v = null;
            try { v = d.getValue(); } catch (Exception e) { continue; }
            if (v == null) continue;
            String s = v.toString();
            if (s.length() < 3) continue;
            stringsSeen++;
            String matched = null;
            for (String k : keys) {
                if (s.contains(k)) { matched = k; break; }
            }
            if (matched == null) continue;
            out.println("STRING_HIT\t" + d.getAddress() + "\t" + matched + "\t" + s.replace("\n", "\\n").substring(0, Math.min(500, s.length())));
            ReferenceIterator refs = currentProgram.getReferenceManager().getReferencesTo(d.getAddress());
            while (refs.hasNext()) {
                Reference r = refs.next();
                Function f = fm.getFunctionContaining(r.getFromAddress());
                if (f != null) hits.putIfAbsent(f, "string:" + matched + " @ " + d.getAddress());
            }
        }
        out.println("STRINGS_SEEN\t" + stringsSeen);
        out.println("HIT_FUNCTIONS\t" + hits.size());
        DecompInterface di2 = new DecompInterface();
        di2.toggleCCode(true);
        di2.toggleSyntaxTree(false);
        di2.setSimplificationStyle("decompile");
        di2.openProgram(currentProgram);
        int done = 0, emitted = 0;
        for (Map.Entry<Function, String> e : hits.entrySet()) {
            Function f = e.getKey();
            done++;
            long sz = f.getBody().getNumAddresses();
            out.println("=== FUNCTION " + f.getName() + " @ " + f.getEntryPoint() + " size=" + sz + " reason=" + e.getValue());
            if (sz <= 12000 && emitted < 80) {
                try {
                    DecompileResults res = di2.decompileFunction(f, 25, monitor);
                    if (res != null && res.decompileCompleted()) {
                        out.println(res.getDecompiledFunction().getC());
                        emitted += 1;
                    } else {
                        out.println("/* decompile incomplete: " + (res == null ? "null" : res.getErrorMessage()) + " */");
                    }
                } catch (Exception ex) {
                    out.println("/* decompile error: " + ex + " */");
                }
            } else {
                out.println("/* skipped: size " + sz + " or emission cap " + emitted + " */");
            }
            out.println("=== END FUNCTION " + f.getName());
        }
        out.println("DECOMPILED\t" + emitted + "\tTOTAL_HITS\t" + done);
        out.close();
        di2.dispose();
        println("DumpInteresting wrote " + outPath + " functions=" + nfunc + " hits=" + hits.size() + " emitted=" + emitted);
    }
}

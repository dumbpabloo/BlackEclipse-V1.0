import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.*;
import ghidra.program.model.listing.*;
import ghidra.program.model.address.*;
import ghidra.program.model.symbol.*;
import ghidra.program.model.mem.*;
import java.io.*;
import java.util.*;

public class DumpInteresting2 extends GhidraScript {
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String outPath = args.length > 0 ? args[0] : "ghidra_interesting2.txt";
        String[] keys = new String[] {
            "safetyCheck", "review_cancelled", "Task stopped for safety", "Checking this action for safety",
            "Action blocked by auto-review", "Send approval for this action immediately", "computer.safety.started",
            "computer.safety.finished", "approvalFailed", "safetyBlocked", "inspection_pending", "confirm MILLISECONDS",
            "https+skydive-v1://chatgpt.com/realtime/sd", "backend-api/wham/usage", "backend-api/tbo/primary",
            "skydive/feedback/complete", "SKYDIVE_SETTINGS_SOCKET", "SKYDIVE_SETTINGS_TOKEN" , "SKYDIVE_HELPER",
            "Clear permanent memory", "Clear shared memory", "permanent memory", "history_items", "CREATE TABLE context_inputs",
            "CREATE TABLE history_items", "Expected a Skydive app command", "Use moveX,Y", "Use scrollDY",
            "computer.commands", "computer.command.results", "computer.input.nack", "session.created",
            "Could not read your ChatGPT credentials", "Sign in with ChatGPT",
            "Sending command feedback", "SkydiveAccessAuthorizer", "Use picture coordinates"
        };
        PrintWriter out = new PrintWriter(new OutputStreamWriter(new FileOutputStream(outPath), "UTF-8"));
        FunctionManager fm = currentProgram.getFunctionManager();
        LinkedHashMap<Function, String> hits = new LinkedHashMap<>();
        HashMap<Long, String> targets = new HashMap<>();
        Listing listing = currentProgram.getListing();
        DataIterator di = listing.getDefinedData(true);
        while (di.hasNext()) {
            Data d = di.next();
            Object v = null;
            try { v = d.getValue(); } catch (Exception e) { continue; }
            if (v == null) continue;
            String s = v.toString();
            for (String k : keys) {
                if (s.contains(k)) {
                    long a = d.getAddress().getOffset();
                    targets.put(a, k + " @ " + d.getAddress());
                    out.println("TARGET\t" + d.getAddress() + "\t" + k + "\t" + s.replace("\n", "\\n").substring(0, Math.min(240, s.length())));
                    ReferenceIterator refs = currentProgram.getReferenceManager().getReferencesTo(d.getAddress());
                    while (refs.hasNext()) {
                        Function f = fm.getFunctionContaining(refs.next().getFromAddress());
                        if (f != null) hits.putIfAbsent(f, "direct:" + k + " @ " + d.getAddress());
                    }
                    break;
                }
            }
        }
        out.println("TARGET_COUNT\t" + targets.size());
        // scan memory for 8-byte pointers to targets
        HashSet<Long> targetSet = new HashSet<>(targets.keySet());
        HashMap<Long, Long> foundPtrs = new HashMap<>(); // pointerAddr -> targetAddr
        Memory mem = currentProgram.getMemory();
        for (MemoryBlock b : mem.getBlocks()) {
            if (!b.isInitialized()) continue;
            long start = b.getStart().getOffset();
            long size = b.getSize();
            byte[] buf = new byte[4 * 1024 * 1024];
            long pos = 0;
            while (pos < size) {
                int n = (int)Math.min(buf.length, size - pos);
                b.getBytes(b.getStart().add(pos), buf, 0, n);
                for (int i = 0; i + 8 <= n; i += 8) {
                    long val = 0;
                    for (int j = 7; j >= 0; j--) val = (val << 8) | (buf[i + j] & 0xffL);
                    if (targetSet.contains(val)) {
                        long pa = start + pos + i;
                        foundPtrs.put(pa, val);
                    }
                }
                pos += n;
            }
        }
        out.println("POINTER_HITS\t" + foundPtrs.size());
        for (Map.Entry<Long, Long> e : foundPtrs.entrySet()) {
            Address pa = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(e.getKey());
            out.println("PTR\t" + pa + "\t-> " + Long.toHexString(e.getValue()));
            ReferenceIterator refs = currentProgram.getReferenceManager().getReferencesTo(pa);
            boolean any = false;
            while (refs.hasNext()) {
                any = true;
                Address from = refs.next().getFromAddress();
                Function f = fm.getFunctionContaining(from);
                if (f != null) hits.putIfAbsent(f, "ptr-ref:" + pa + " -> " + targets.get(e.getValue()));
            }
            if (!any) {
                // maybe a second-level pointer points at pa
                byte[] pat = new byte[8];
                long v = pa.getOffset();
                for (int j = 0; j < 8; j++) { pat[j] = (byte)(v & 0xff); v >>= 8; }
                for (MemoryBlock b : mem.getBlocks()) {
                    if (!b.isInitialized()) continue;
                    byte[] buf = new byte[(int)Math.min(Integer.MAX_VALUE, b.getSize())];
                    if (buf.length > 4*1024*1024) continue;
                    b.getBytes(b.getStart(), buf, 0, buf.length);
                    outer: for (int i = 0; i + 8 <= buf.length; i += 8) {
                        boolean ok = true;
                        for (int j = 0; j < 8; j++) if (buf[i+j] != pat[j]) { ok = false; break; }
                        if (ok) {
                            Address ppa = b.getStart().add(i);
                            out.println("PTR2\t" + ppa + "\t-> " + pa);
                            ReferenceIterator ri = currentProgram.getReferenceManager().getReferencesTo(ppa);
                            while (ri.hasNext()) {
                                Function f = fm.getFunctionContaining(ri.next().getFromAddress());
                                if (f != null) hits.putIfAbsent(f, "ptr2-ref:" + ppa + " -> " + targets.get(e.getValue()));
                            }
                        }
                    }
                }
            }
        }
        out.println("HIT_FUNCTIONS\t" + hits.size());
        DecompInterface di2 = new DecompInterface();
        di2.toggleCCode(true);
        di2.toggleSyntaxTree(false);
        di2.setSimplificationStyle("decompile");
        di2.openProgram(currentProgram);
        int emitted = 0;
        for (Map.Entry<Function, String> e : hits.entrySet()) {
            Function f = e.getKey();
            long sz = f.getBody().getNumAddresses();
            out.println("=== FUNCTION " + f.getName() + " @ " + f.getEntryPoint() + " size=" + sz + " reason=" + e.getValue());
            if (sz <= 12000 && emitted < 60) {
                try {
                    DecompileResults res = di2.decompileFunction(f, 25, monitor);
                    if (res != null && res.decompileCompleted()) {
                        out.println(res.getDecompiledFunction().getC());
                        emitted += 1;
                    } else out.println("/* incomplete " + (res == null ? "null" : res.getErrorMessage()) + " */");
                } catch (Exception ex) { out.println("/* error " + ex + " */"); }
            } else out.println("/* skipped size=" + sz + " emitted=" + emitted + " */");
            out.println("=== END FUNCTION " + f.getName());
        }
        out.println("DECOMPILED\t" + emitted + "\tTOTAL_HITS\t" + hits.size());
        out.close();
        di2.dispose();
        println("DumpInteresting2 wrote " + outPath + " targets=" + targets.size() + " ptrs=" + foundPtrs.size() + " funcs=" + hits.size() + " emitted=" + emitted);
    }
}

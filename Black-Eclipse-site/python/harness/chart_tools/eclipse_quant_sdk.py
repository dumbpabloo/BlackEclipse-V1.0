"""Compact embedded `eclipse_quant` SDK injected into the sandboxed Python runner.

Kept compact so `ECLIPSE_QUANT_PRELUDE + model_source` stays comfortably under
`AnalysisRequest.source`'s 20,000-character limit while leaving >10KB for
user/AI-authored quantitative models.
"""

from __future__ import annotations

ECLIPSE_QUANT_PRELUDE = r'''import math as _eq_m, numpy as _eq_n, pandas as _eq_p
def _en(v):
 if v is None: return None
 try: f=float(v)
 except (TypeError,ValueError): return None
 return round(f,8) if _eq_m.isfinite(f) else None
def _es(vs,ml=None):
 if vs is None: return []
 a=vs.to_numpy() if hasattr(vs,"to_numpy") else (vs.tolist() if hasattr(vs,"tolist") else list(vs))
 o=[_en(v) for v in a]
 return o[-ml:] if ml and len(o)>ml else o
def _ess(vs,ml=None):
 if vs is None: return []
 a=vs.to_numpy() if hasattr(vs,"to_numpy") else (vs.tolist() if hasattr(vs,"tolist") else list(vs))
 o=[]
 for v in a:
  if v is None or (isinstance(v,(float,_eq_n.floating)) and not _eq_m.isfinite(float(v))): o.append(None)
  elif isinstance(v,(int,_eq_n.integer)): o.append(int(v))
  else: o.append(str(v))
 return o[-ml:] if ml and len(o)>ml else o
def _efm(v):
 if isinstance(v,(int,_eq_n.integer)): return int(v)
 if isinstance(v,(float,_eq_n.floating)):
  f=float(v)
  return round(f,6) if _eq_m.isfinite(f) else "N/A"
 return str(v)[:80]
class _LayerBuilder:
 def __init__(self,title,placement="pane",height=0.22,domain=None,bars=None,max_points=5000):
  self.title,self.placement,self.height,self.domain=str(title)[:60],placement,float(height),domain
  self._bars,self._mp,self.commands,self.readouts=bars or [],max_points,[],[]
 def line(self,name,values,color=None,width=1.6,dashed=False,label=None):
  c={"t":"line","values":_es(values,self._mp),"label":str(label or name)[:40],"width":max(1.0,min(4.0,float(width)))}
  if color: c["color"]=str(color)
  if dashed: c["dashed"]=True
  self.commands.append(c); return self
 def band(self,name,upper,lower,fill="rgba(96,165,250,0.14)",upper_color=None,lower_color=None,label=None):
  c={"t":"band","upper":_es(upper,self._mp),"lower":_es(lower,self._mp),"fill":str(fill),"label":str(label or name)[:40]}
  if upper_color: c["upperColor"]=str(upper_color)
  if lower_color: c["lowerColor"]=str(lower_color)
  self.commands.append(c); return self
 def histogram(self,name,values,up_color="#22c55e",down_color="#ef4444",label=None):
  self.commands.append({"t":"histogram","values":_es(values,self._mp),"upColor":str(up_color),"downColor":str(down_color),"label":str(label or name)[:40]}); return self
 def bars(self,name,values,color=None,negative=False,label=None):
  c={"t":"bars","values":_es(values,self._mp),"label":str(label or name)[:40],"negative":bool(negative)}
  if color: c["color"]=str(color)
  self.commands.append(c); return self
 def regime(self,name,states,palette=None,labels=None,opacity=0.10):
  dp={"0":"#22c55e","1":"#eab308","2":"#ef4444","3":"#60a5fa"}
  c={"t":"regime","states":_ess(states,self._mp),"palette":{str(k):str(v) for k,v in (palette or dp).items()},"opacity":max(0.02,min(0.45,float(opacity))),"label":str(name)[:40]}
  if labels: c["labels"]={str(k):str(v)[:32] for k,v in labels.items()}
  self.commands.append(c); return self
 def markers(self,name,points,label=None):
  norm=[]
  for p in (points or [])[:1000]:
   if not isinstance(p,dict): continue
   t,pr=p.get("time"),_en(p.get("price"))
   if t is None or pr is None: continue
   it={"time":int(t),"price":pr,"side":str(p.get("side") or "neutral")}
   for k in ("shape","position","color","label"):
    if p.get(k) is not None: it[k]=str(p[k])[:32]
   if p.get("size") is not None and _en(p.get("size")) is not None: it["size"]=_en(p.get("size"))
   norm.append(it)
  if norm: self.commands.append({"t":"markers","points":norm,"label":str(label or name)[:40]})
  return self
 def rule(self,price=None,time=None,color=None,label=None,dashed=True):
  c={"t":"rule","dashed":bool(dashed)}
  if price is not None:
   p=_en(price)
   if p is None: return self
   c["price"]=p
  if time is not None: c["time"]=int(time)
  if color: c["color"]=str(color)
  if label: c["label"]=str(label)[:40]
  self.commands.append(c); return self
 def zone(self,time1,time2,price1,price2,fill="rgba(96,165,250,0.12)",stroke=None,label=None):
  p1,p2=_en(price1),_en(price2)
  if p1 is None or p2 is None: return self
  c={"t":"zone","time1":int(time1),"time2":int(time2),"price1":p1,"price2":p2,"fill":str(fill)}
  if stroke: c["stroke"]=str(stroke)
  if label: c["label"]=str(label)[:40]
  self.commands.append(c); return self
 def text(self,text,time=None,price=None,color=None,align="left",size=10):
  c={"t":"text","text":str(text)[:120],"align":align,"size":int(size)}
  if time is not None: c["time"]=int(time)
  if price is not None and _en(price) is not None: c["price"]=_en(price)
  if color: c["color"]=str(color)
  self.commands.append(c); return self
 def readout(self,label,value,color=None):
  it={"label":str(label)[:32],"value":str(value)[:40]}
  if color: it["color"]=str(color)
  self.readouts.append(it); return self
 def unavailable(self,message):
  self.commands.append({"t":"unavailable","message":str(message)[:200]}); return self
 def to_output(self,iid,tid):
  o={"instanceId":iid,"toolId":tid,"title":self.title,"placement":self.placement,"display":self.commands,"readout":self.readouts}
  if isinstance(self.domain,dict):
   lo,hi=_en(self.domain.get("min")),_en(self.domain.get("max"))
   if lo is not None and hi is not None and hi>lo: o["domain"]={"min":lo,"max":hi}
  return o
class _MonitorBuilder:
 def __init__(self): self.commands,self.readouts,self.metrics=[],[],{}
 def kpis(self,mapping):
  items=[]
  for k,v in dict(mapping or {}).items():
   ks=str(k)[:32]
   vs=str(v)[:40] if isinstance(v,str) else str(_efm(v))
   self.metrics[ks]=_efm(v); items.append({"label":ks,"value":vs}); self.readouts.append({"label":ks,"value":vs})
  if items: self.commands.append({"t":"legend","items":items})
  return self
 def table(self,title,columns,rows):
  cols=[str(c)[:32] for c in list(columns or [])[:12]]
  rs=[[_efm(cell) for cell in list(r)[:len(cols)]] for r in list(rows or [])[:40]]
  self.commands.append({"t":"table","title":str(title)[:60],"columns":cols,"rows":rs}); return self
 def gauge(self,label,value,min_val=0.0,max_val=100.0,fmt=None):
  v=_en(value)
  if v is None: return self
  c={"t":"gauge","label":str(label)[:40],"value":v,"min":float(min_val),"max":float(max_val)}
  if fmt: c["format"]=str(fmt)[:24]
  self.commands.append(c); return self
 def text(self,text):
  self.commands.append({"t":"text","text":str(text)[:240]}); return self
 def unavailable(self,message):
  self.commands.append({"t":"unavailable","message":str(message)[:200]}); return self
 def to_output(self,iid,tid,title):
  return {"instanceId":iid,"toolId":tid,"title":f"{title} · Monitor","placement":"dock","display":self.commands,"readout":self.readouts}
class QuantContext:
 def __init__(self,pl):
  self.symbol=str(pl.get("symbol") or ""); self.market=str(pl.get("market") or ""); self.timeframe=str(pl.get("timeframe") or "1D")
  self.bars=pl.get("bars") or []; self.orderflow=pl.get("orderflow") or {}; self.params=dict(pl.get("params") or {})
  self.title=str(pl.get("title") or "Quant Model"); self.tool_id=str(pl.get("toolId") or "model")
  self.instance_id=str(pl.get("instanceId") or self.tool_id); self.max_points=int(pl.get("maxPoints") or 5000)
  self.overlay=_LayerBuilder(self.title,"overlay",bars=self.bars,max_points=self.max_points)
  self._panes=[]; self.monitor=_MonitorBuilder(); self.warnings=[]; self._dfc=None
 def bars_df(self):
  if self._dfc is None:
   if not self.bars: self._dfc=_eq_p.DataFrame(columns=["time","open","high","low","close","volume"])
   else:
    df=_eq_p.DataFrame(self.bars)
    for c in ("time","open","high","low","close","volume"):
     if c not in df.columns: df[c]=0.0 if c=="volume" else _eq_n.nan
     df[c]=_eq_p.to_numeric(df[c],errors="coerce")
    self._dfc=df[["time","open","high","low","close","volume"]].reset_index(drop=True)
  return self._dfc.copy()
 def pane(self,title,height=0.22,domain=None):
  p=_LayerBuilder(title,"pane",height,domain,self.bars,self.max_points); self._panes.append(p); return p
 def warn(self,msg):
  m=str(msg)[:200]
  if m and m not in self.warnings: self.warnings.append(m)
 def _ann(self):
  cr=self.market.lower()=="crypto"
  return {"1m":525600,"3m":175200,"5m":105120,"15m":35040,"30m":17520,"1H":8760 if cr else 1638,"2H":4380 if cr else 819,"4H":2190 if cr else 403,"1D":365 if cr else 252,"1W":52,"1M":12}.get(self.timeframe.strip(),252)
 def backtest(self,signals,fee_bps=5.0,slippage_bps=2.0,initial_capital=10000.0,annual_factor=None):
  df=self.bars_df(); n=len(df)
  if n<3: self.warn("Insufficient bars for backtest (need >= 3)."); return {"equity":[],"drawdown":[],"returns":[],"markers":[],"metrics":{}}
  cl,ts=df["close"].to_numpy(dtype=float),df["time"].to_numpy(dtype=float)
  sg=_eq_n.asarray(list(signals),dtype=float)
  if len(sg)!=n: raise ValueError(f"signals length ({len(sg)}) must match bars length ({n})")
  sg=_eq_n.where(_eq_n.isfinite(sg),_eq_n.sign(sg),0.0)
  pos=_eq_n.roll(sg,1); pos[0]=0.0
  br=_eq_n.zeros(n,dtype=float); v=(cl[:-1]>0)&_eq_n.isfinite(cl[:-1])&_eq_n.isfinite(cl[1:])
  br[1:]=_eq_n.where(v,(cl[1:]/cl[:-1])-1.0,0.0)
  bps=(float(fee_bps)+float(slippage_bps))/10000.0
  sr=pos*br-_eq_n.abs(_eq_n.diff(pos,prepend=0.0))*bps
  eq=float(initial_capital)*_eq_n.cumprod(1.0+sr); pk=_eq_n.maximum.accumulate(eq)
  dd=_eq_n.where(pk>0,(eq/pk)-1.0,0.0)
  mk,tr,ep=[], [],None
  for i in range(1,n):
   pp,cp=pos[i-1],pos[i]
   if pp!=cp:
    tm=int(ts[i]) if _eq_m.isfinite(ts[i]) else i; px=float(cl[i])
    if pp!=0.0 and ep is not None and ep>0:
     pnl=pp*((px/ep)-1.0)-2.0*bps; tr.append(pnl)
     if cp==0.0: mk.append({"time":tm,"price":px,"side":"neutral","shape":"diamond","position":"aboveBar" if pp>0 else "belowBar","color":"#94a3b8","label":f"EXIT {pnl*100:+.1f}%"})
    if cp>0: ep=px; mk.append({"time":tm,"price":px,"side":"up","shape":"arrowUp","position":"belowBar","color":"#22c55e","label":"LONG"})
    elif cp<0: ep=px; mk.append({"time":tm,"price":px,"side":"down","shape":"arrowDown","position":"aboveBar","color":"#ef4444","label":"SHORT"})
    else: ep=None
  ann=float(annual_factor or self._ann()); mr,st=float(_eq_n.mean(sr)),float(_eq_n.std(sr,ddof=1)) if n>1 else 0.0
  dn=sr[sr<0]; ds=float(_eq_n.std(dn,ddof=1)) if len(dn)>1 else 0.0
  ws=[x for x in tr if x>0]; ls=[abs(x) for x in tr if x<0]
  if not tr: self.warn("Backtest produced 0 closed trades on the current window.")
  mt={"Total Return":f"{float((eq[-1]/initial_capital)-1.0)*100:+.2f}%","Sharpe":round((mr/st)*_eq_m.sqrt(ann) if st>1e-12 else 0.0,2),"Sortino":round((mr/ds)*_eq_m.sqrt(ann) if ds>1e-12 else 0.0,2),"Max DD":f"{float(_eq_n.min(dd))*100:.2f}%","Win Rate":f"{(len(ws)/len(tr) if tr else 0.0)*100:.1f}%","Profit Factor":round(sum(ws)/sum(ls) if ls and sum(ls)>1e-12 else (99.0 if ws else 0.0),2),"Trades":len(tr),"Fees+Slip":f"{fee_bps+slippage_bps:.1f} bps"}
  return {"equity":_es(eq,self.max_points),"drawdown":_es(dd*100.0,self.max_points),"returns":_es(sr,self.max_points),"markers":mk,"metrics":mt}
 def to_bundle(self):
  ps=[p.to_output(f"{self.instance_id}:pane:{i}",f"{self.tool_id}:pane:{i}") for i,p in enumerate(self._panes[:4]) if p.commands]
  b={"instanceId":self.instance_id,"toolId":self.tool_id,"title":self.title,"metrics":self.monitor.metrics,"warnings":self.warnings}
  if self.overlay.commands: b["overlay"]=self.overlay.to_output(f"{self.instance_id}:overlay",self.tool_id)
  if ps: b["panes"]=ps
  if self.monitor.commands: b["monitor"]=self.monitor.to_output(f"{self.instance_id}:monitor",self.tool_id,self.title)
  return b
'''

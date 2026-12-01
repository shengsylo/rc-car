# 去掉 #ifndef DESK_HOST ... #endif（处理嵌套），给主机测试用
import sys, re
out=[]; depth=0; skip=0
for line in open(sys.argv[1], encoding='utf-8'):
    t=line.strip()
    if skip:
        if re.match(r'#\s*if', t): skip+=1
        elif re.match(r'#\s*endif', t): skip-=1
        elif skip==1 and re.match(r'#\s*else', t): skip=0; continue
        continue
    if t.startswith('#ifndef DESK_HOST'): skip=1; continue
    out.append(line)
open(sys.argv[2],'w',encoding='utf-8').write(''.join(out))

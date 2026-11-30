import json,csv,os,sys,collections
SRC=sys.argv[1]; d=json.load(open(SRC))
items={}; groups={}; menus=[]
def opt_from(x):
    nested=[og['guid'] for og in x.get('optionGroups',[])]
    for og in x.get('optionGroups',[]): add_group(og)
    return dict(item_guid=x['guid'],name=x['name'],price=x.get('price'),is_default=bool(x.get('isDefault')),max_selections=x.get('maxSelections'),plu=x.get('plu') or None,sku=x.get('sku'),nested_group_guids=nested)
def add_group(og):
    if og['guid'] in groups: return
    g=dict(guid=og['guid'],name=og['name'],min_selections=og.get('minSelections'),max_selections=og.get('maxSelections'),
           pricing_mode=og.get('pricingMode'),is_size_group=og.get('pricingMode')=='REPLACES_PRICE',
           pricing_strategy=og.get('pricingStrategy'),pricing_strategy_rules=og.get('pricingStrategyRules'),
           default_options_charge_price=og.get('defaultOptionsChargePrice'),default_options_substitution_pricing=og.get('defaultOptionsSubstitutionPricing'),
           visibility=og.get('visibility'),options=[])
    groups[og['guid']]=g
    g['options']=[opt_from(x) for x in og.get('items',[])]
def add_item(i,placement):
    for og in i['optionGroups']: add_group(og)
    it=items.get(i['guid'])
    if not it:
        it=dict(guid=i['guid'],name=i['name'],description=i.get('description') or '',price=i.get('price'),menu_specific_prices=i.get('prices') or [],
                plu=i.get('plu') or None,sku=i.get('sku'),unit_of_measure=i.get('unitOfMeasure'),calories=i.get('calories'),
                visibility=i.get('visibility'),orderable_online=i.get('orderableOnline'),
                modifier_group_guids=[og['guid'] for og in i['optionGroups']],placements=[])
        items[i['guid']]=it
    it['placements'].append(placement)
def walk(menu,g,path):
    node=dict(guid=g['guid'],name=g['name'],path=path,visibility=g.get('visibility'),item_guids=[],subgroups=[])
    for i in g['items']:
        if not i.get('name'): continue
        add_item(i,dict(menu=menu,menu_group=' › '.join(path)))
        node['item_guids'].append(i['guid'])
    node['subgroups']=[walk(menu,s,path+[s['name']]) for s in g.get('subgroups',[])]
    return node
for m in d['menus']:
    menus.append(dict(guid=m['guid'],name=m['name'],visibility=m.get('visibility'),orderable_online=m.get('orderableOnline'),
        available_all_times=m.get('availableAllTimes'),available_all_days=m.get('availableAllDays'),
        start_time_local=m.get('startTimeHHmmLocalStandardTime'),end_time_local=m.get('endTimeHHmmLocalStandardTime'),
        days_available_bits=m.get('daysAvailableBits'),groups=[walk(m['name'],g,[g['name']]) for g in m['groups']]))
pre=[dict(guid=p['guid'],name=p['name'],is_default=p.get('isDefault'),premodifiers=[dict(guid=x['guid'],name=x['name'],base_price=x.get('basePrice'),display_mode=x.get('displayMode'),scale_price=x.get('scalePrice'),scale_factor=x.get('scaleFactor')) for x in p.get('premodifiers',[])]) for p in d.get('premodifierGroups',[])]
# usage counts
use=collections.Counter(g for it in items.values() for g in it['modifier_group_guids'])
for g in groups.values(): g['attached_to_item_count']=use[g['guid']]
db=dict(source='Toast MenuExportV2, Nettare (restaurant 186645), business date 2026-11-28',
        counts=dict(menus=len(menus),items=len(items),modifier_groups=len(groups),modifier_options=sum(len(g['options']) for g in groups.values())),
        menus=menus,items=sorted(items.values(),key=lambda x:x['name'].lower()),modifier_groups=sorted(groups.values(),key=lambda x:x['name'].lower()),premodifier_groups=pre)
json.dump(db,open('nettare_menu_db.json','w'),indent=2,ensure_ascii=False)
with open('items.csv','w',newline='') as f:
    w=csv.writer(f); w.writerow(['item_guid','name','price','size_options','plu','description','modifier_groups','menus'])
    for it in db['items']:
        sz=[g for gid in it['modifier_group_guids'] if (g:=groups[gid])['is_size_group']]
        w.writerow([it['guid'],it['name'],it['price'],'; '.join(f"{o['name']}={o['price']}" for g in sz for o in g['options']),it['plu'] or '',it['description'],
            '; '.join(groups[g]['name'] for g in it['modifier_group_guids'] if not groups[g]['is_size_group']),'; '.join(sorted({p['menu']+' › '+p['menu_group'] for p in it['placements']}))])
with open('modifier_options.csv','w',newline='') as f:
    w=csv.writer(f); w.writerow(['group_guid','group_name','min','max','pricing_mode','is_size_group','option_item_guid','option_name','price','is_default','nested_groups','attached_to_items'])
    for g in db['modifier_groups']:
        for o in g['options']:
            w.writerow([g['guid'],g['name'],g['min_selections'],g['max_selections'],g['pricing_mode'],g['is_size_group'],o['item_guid'],o['name'],o['price'],o['is_default'],'; '.join(groups[n]['name'] for n in o['nested_group_guids']),g['attached_to_item_count']])
print(db['counts'])

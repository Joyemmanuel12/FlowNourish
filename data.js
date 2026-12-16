/* FlowNourish — period nutrition rules and food database.
   Each food has tags; the verdict engine in app.js scores the tags.
   Informational only, not medical advice. */
'use strict';

// Weight of each nutrition tag during an active period. Positive helps, negative hurts.
const TAGS = {
  mag:        { w: 1,    good: true,  text: 'Rich in magnesium, which helps relax uterine muscles' },
  iron:       { w: 1,    good: true,  text: 'Contains iron, which replaces what you lose during your period' },
  omega3:     { w: 1.5,  good: true,  text: 'Omega-3s can lower the prostaglandins behind cramps' },
  potassium:  { w: 1,    good: true,  text: 'Potassium helps balance fluids and ease bloating' },
  antiinf:    { w: 1,    good: true,  text: 'Anti-inflammatory' },
  hydrating:  { w: 1,    good: true,  text: 'Hydrating' },
  warm:       { w: 0.5,  good: true,  text: 'Served warm, and warmth can help relax cramping muscles' },
  calcium:    { w: 0.5,  good: true,  text: 'Calcium is linked to milder PMS symptoms' },
  b6:         { w: 0.5,  good: true,  text: 'Vitamin B6 may ease mood swings and bloating' },
  protein:    { w: 0.5,  good: true,  text: 'Protein keeps your energy steady' },
  lean:       { w: 1,    good: true,  text: 'Lean protein that is easy to digest' },
  debloat:    { w: 1,    good: true,  text: 'Helps your body shed extra water and ease bloating' },
  probiotic:  { w: 0.5,  good: true,  text: 'Probiotics support digestion' },
  fiber:      { w: 0.5,  good: true,  text: 'Fibre helps with constipation' },
  caffeine:   { w: -2,   good: false, text: 'Caffeine narrows blood vessels and can make cramps worse' },
  lowcaffeine:{ w: -1,   good: false, text: 'Has some caffeine' },
  sugar:      { w: -2,   good: false, text: 'Refined sugar spikes inflammation and causes energy crashes' },
  natsugar:   { w: -0.5, good: false, text: 'Fairly high in sugar' },
  sodium:     { w: -2,   good: false, text: 'High in salt, which makes you hold water and bloat' },
  alcohol:    { w: -3,   good: false, text: 'Alcohol dehydrates you and worsens cramps and headaches' },
  satfat:     { w: -1.5, good: false, text: 'Heavy saturated fat can raise inflammatory prostaglandins' },
  fried:      { w: -1.5, good: false, text: 'Fried and greasy, so harder to digest and can worsen nausea' },
  spicy:      { w: -1,   good: false, text: 'Spicy food can upset digestion and worsen diarrhoea' },
  redmeat:    { w: -1.5, good: false, text: 'Red meat is high in arachidonic acid, linked to stronger cramps' },
  carbonated: { w: -1,   good: false, text: 'Fizzy drinks trap gas and can worsen bloating' },
  processed:  { w: -1,   good: false, text: 'Highly processed' },
  refined:    { w: -1,   good: false, text: 'Refined carbs cause quick blood-sugar swings' },
  dairy:      { w: 0,    good: false, text: 'Dairy can worsen bloating or diarrhoea for some people' },
};

// Better options by trigger tag, most important first. Each name must exist in FOODS.
const TAG_SWAPS = {
  alcohol:    ['Hibiscus tea', 'Coconut water', 'Warm water with lemon'],
  caffeine:   ['Ginger tea', 'Peppermint tea', 'Hibiscus tea'],
  sugar:      ['Dark chocolate', 'Banana', 'Berries'],
  redmeat:    ['Grilled fish', 'Grilled chicken', 'Lentil soup'],
  fried:      ['Grilled chicken', 'Baked sweet potato', 'Boiled plantain'],
  satfat:     ['Grilled salmon', 'Grilled chicken', 'Lentil soup'],
  sodium:     ['Almonds', 'Cucumber', 'Avocado'],
  carbonated: ['Water', 'Coconut water', 'Peppermint tea'],
  spicy:      ['Chicken soup', 'Congee', 'Ginger tea'],
  refined:    ['Brown rice', 'Oatmeal', 'Quinoa'],
  processed:  ['Grilled chicken', 'Salad', 'Eggs'],
  lowcaffeine:['Ginger tea', 'Chamomile tea'],
  natsugar:   ['Berries', 'Banana'],
};

// n: name, a: aliases, t: tags, r: region or cuisine (optional), s: specific swaps, f: fixed verdict
const FOODS = [
  // Drinks
  { n: 'Water', a: ['plain water', 'glass of water'], t: 'hydrating', f: 'great' },
  { n: 'Warm water with lemon', a: ['lemon water', 'warm lemon water', 'warm water', 'hot water'], t: 'hydrating warm antiinf', f: 'great' },
  { n: 'Ginger tea', a: ['ginger', 'ginger infusion'], t: 'antiinf warm hydrating debloat' },
  { n: 'Peppermint tea', a: ['mint tea', 'peppermint'], t: 'warm hydrating debloat antiinf' },
  { n: 'Chamomile tea', a: ['chamomile', 'herbal tea', 'herb tea', 'tisane'], t: 'warm hydrating antiinf' },
  { n: 'Hibiscus tea', a: ['hibiscus', 'zobo', 'sobolo', 'bissap', 'agua de jamaica', 'sorrel drink'], t: 'hydrating antiinf warm' },
  { n: 'Raspberry leaf tea', a: ['raspberry leaf'], t: 'warm hydrating mag' },
  { n: 'Rooibos tea', a: ['rooibos', 'red bush tea'], t: 'warm hydrating antiinf' },
  { n: 'Green tea', a: [], t: 'lowcaffeine antiinf warm hydrating' },
  { n: 'Black tea', a: ['tea', 'english breakfast', 'chai tea'], t: 'lowcaffeine warm hydrating' },
  { n: 'Masala chai', a: ['chai', 'chai latte'], t: 'lowcaffeine sugar warm dairy' },
  { n: 'Matcha latte', a: ['matcha'], t: 'lowcaffeine antiinf warm dairy' },
  { n: 'Coffee', a: ['black coffee', 'hot coffee', 'espresso', 'americano', 'latte', 'cappuccino', 'flat white'], t: 'caffeine' },
  { n: 'Iced coffee', a: ['cold brew', 'frappuccino', 'iced latte'], t: 'caffeine sugar dairy' },
  { n: 'Energy drink', a: ['red bull', 'monster'], t: 'caffeine sugar carbonated processed', s: ['Coconut water', 'Ginger tea', 'Banana'] },
  { n: 'Soda', a: ['cola', 'coke', 'pepsi', 'soft drink', 'fizzy drink', 'pop', 'caffeinated soda'], t: 'sugar caffeine carbonated processed', s: ['Hibiscus tea', 'Coconut water', 'Ginger tea'] },
  { n: 'Diet soda', a: ['diet coke', 'coke zero', 'diet cola'], t: 'caffeine carbonated processed', s: ['Hibiscus tea', 'Coconut water', 'Water'] },
  { n: 'Sparkling water', a: ['soda water', 'seltzer', 'fizzy water'], t: 'hydrating carbonated' },
  { n: 'Coconut water', a: [], t: 'hydrating potassium mag' },
  { n: 'Orange juice', a: ['juice', 'fruit juice', 'apple juice'], t: 'natsugar hydrating potassium' },
  { n: 'Fruit smoothie', a: ['smoothie', 'green smoothie'], t: 'natsugar potassium hydrating fiber' },
  { n: 'Milk', a: ['cow milk', 'glass of milk'], t: 'dairy calcium protein' },
  { n: 'Plant milk', a: ['oat milk', 'almond milk', 'soy milk'], t: 'calcium' },
  { n: 'Golden milk', a: ['turmeric latte', 'haldi doodh', 'turmeric milk'], t: 'antiinf warm calcium dairy' },
  { n: 'Hot chocolate', a: ['cocoa', 'hot cocoa', 'milo'], t: 'sugar dairy warm mag' },
  { n: 'Wine', a: ['red wine', 'white wine', 'prosecco', 'champagne'], t: 'alcohol' },
  { n: 'Beer', a: ['lager', 'ale', 'cider'], t: 'alcohol carbonated' },
  { n: 'Cocktail', a: ['margarita', 'mojito', 'spirits', 'vodka', 'rum', 'gin', 'whiskey', 'tequila'], t: 'alcohol sugar' },
  { n: 'Bone broth', a: ['broth', 'stock'], t: 'warm hydrating protein' },

  // Proteins
  { n: 'Grilled salmon', a: ['salmon', 'baked salmon'], t: 'omega3 antiinf protein b6' },
  { n: 'Grilled fish', a: ['fish', 'baked fish', 'white fish', 'tilapia', 'cod', 'grilled tilapia'], t: 'omega3 lean protein' },
  { n: 'Sardines', a: ['mackerel', 'herring', 'pilchards'], t: 'omega3 calcium iron protein' },
  { n: 'Tuna', a: ['tuna salad', 'canned tuna'], t: 'omega3 protein lean' },
  { n: 'Shrimp', a: ['prawns', 'grilled shrimp'], t: 'lean protein' },
  { n: 'Grilled chicken', a: ['chicken', 'chicken breast', 'baked chicken', 'roast chicken', 'grilled chicken breast'], t: 'lean protein b6' },
  { n: 'Fried chicken', a: ['kfc', 'chicken wings', 'wings', 'chicken nuggets', 'nuggets'], t: 'fried satfat sodium' },
  { n: 'Eggs', a: ['egg', 'boiled egg', 'scrambled eggs', 'omelette', 'omelet'], t: 'protein iron b6' },
  { n: 'Steak', a: ['beef', 'red meat', 'lamb', 'goat meat', 'pork', 'ribs', 'roast beef', 'mutton'], t: 'iron protein redmeat satfat' },
  { n: 'Burger', a: ['hamburger', 'cheeseburger'], t: 'redmeat satfat sodium refined' },
  { n: 'Bacon', a: ['sausage', 'ham', 'salami', 'hot dog', 'pepperoni', 'processed meat'], t: 'processed sodium satfat redmeat' },
  { n: 'Tofu', a: ['tempeh', 'bean curd'], t: 'iron calcium mag protein' },
  { n: 'Lentils', a: ['lentil', 'red lentils'], t: 'iron mag fiber protein potassium' },
  { n: 'Lentil soup', a: ['dal', 'daal', 'dhal', 'misir wot', 'lentil stew'], t: 'iron mag fiber protein warm' , r: 'South Asian / East African' },
  { n: 'Beans', a: ['black beans', 'kidney beans', 'baked beans', 'pinto beans', 'red beans'], t: 'iron mag fiber protein potassium' },
  { n: 'Chickpeas', a: ['chickpea', 'garbanzo'], t: 'iron mag fiber protein b6' },
  { n: 'Hummus', a: ['houmous'], t: 'iron mag protein fiber', r: 'Middle Eastern' },

  // Vegetables
  { n: 'Spinach', a: ['spinach salad', 'sauteed spinach'], t: 'iron mag potassium' },
  { n: 'Kale', a: ['collard greens', 'leafy greens', 'greens', 'chard'], t: 'iron mag calcium antiinf' },
  { n: 'Broccoli', a: [], t: 'fiber calcium antiinf' },
  { n: 'Salad', a: ['green salad', 'garden salad', 'mixed salad'], t: 'hydrating antiinf fiber' },
  { n: 'Cucumber', a: ['cucumbers'], t: 'hydrating debloat' },
  { n: 'Celery', a: ['fennel', 'asparagus'], t: 'hydrating debloat' },
  { n: 'Baked sweet potato', a: ['sweet potato', 'yam', 'roasted sweet potato'], t: 'potassium fiber b6 antiinf' },
  { n: 'Avocado', a: ['guacamole'], t: 'potassium mag fiber' },
  { n: 'Vegetable soup', a: ['veggie soup', 'minestrone', 'pumpkin soup', 'tomato soup'], t: 'warm hydrating antiinf fiber' },
  { n: 'Chicken soup', a: ['chicken noodle soup', 'chicken broth'], t: 'warm hydrating lean protein' },

  // Fruit
  { n: 'Banana', a: ['bananas'], t: 'potassium mag b6' },
  { n: 'Berries', a: ['strawberries', 'blueberries', 'raspberries', 'blackberries'], t: 'antiinf fiber hydrating' },
  { n: 'Watermelon', a: ['melon'], t: 'hydrating potassium debloat' },
  { n: 'Pineapple', a: [], t: 'antiinf hydrating debloat' },
  { n: 'Papaya', a: ['pawpaw'], t: 'antiinf debloat fiber' },
  { n: 'Orange', a: ['oranges', 'mandarin', 'clementine', 'grapefruit'], t: 'hydrating antiinf fiber' },
  { n: 'Mango', a: ['mangoes'], t: 'natsugar antiinf fiber' },
  { n: 'Apple', a: ['apples', 'pear'], t: 'fiber hydrating' },
  { n: 'Dates', a: ['date fruit', 'medjool dates'], t: 'iron potassium mag natsugar' },

  // Grains, seeds, snacks
  { n: 'Oatmeal', a: ['oats', 'porridge', 'overnight oats'], t: 'mag iron fiber warm' },
  { n: 'Quinoa', a: [], t: 'mag iron protein fiber' },
  { n: 'Brown rice', a: [], t: 'mag fiber' },
  { n: 'White rice', a: ['rice', 'steamed rice', 'plain rice'], t: 'refined' },
  { n: 'Pasta', a: ['spaghetti', 'noodles', 'macaroni'], t: 'refined' },
  { n: 'White bread', a: ['bread', 'toast', 'bagel', 'baguette', 'roll'], t: 'refined sodium' },
  { n: 'Wholegrain bread', a: ['whole wheat bread', 'brown bread', 'rye bread', 'sourdough'], t: 'fiber mag' },
  { n: 'Almonds', a: ['unsalted almonds', 'cashews', 'walnuts', 'nuts', 'mixed nuts'], t: 'mag protein calcium' },
  { n: 'Pumpkin seeds', a: ['pepitas', 'sunflower seeds', 'seeds', 'chia seeds', 'flaxseed', 'flax seeds'], t: 'mag iron omega3' },
  { n: 'Peanut butter', a: ['groundnuts', 'peanuts', 'nut butter'], t: 'mag protein' },
  { n: 'Dark chocolate', a: ['70% chocolate', 'cacao'], t: 'mag iron natsugar antiinf' },
  { n: 'Yogurt', a: ['greek yogurt', 'yoghurt', 'kefir', 'curd', 'dahi'], t: 'probiotic calcium protein dairy' },
  { n: 'Chips', a: ['crisps', 'potato chips', 'tortilla chips', 'doritos', 'plantain chips'], t: 'sodium fried processed' },
  { n: 'Popcorn', a: ['salted popcorn', 'buttered popcorn'], t: 'sodium fiber' },
  { n: 'Pretzels', a: ['crackers', 'salted crackers'], t: 'sodium refined' },

  // Sweets & fast food
  { n: 'Milk chocolate', a: ['chocolate', 'chocolate bar', 'candy bar', 'snickers', 'kitkat'], t: 'sugar satfat dairy' },
  { n: 'Candy', a: ['sweets', 'gummies', 'lollies'], t: 'sugar processed' },
  { n: 'Cake', a: ['cupcake', 'brownie', 'pastry', 'croissant', 'muffin'], t: 'sugar refined satfat' },
  { n: 'Cookies', a: ['biscuits', 'cookie'], t: 'sugar refined' },
  { n: 'Donut', a: ['doughnut'], t: 'sugar fried refined' },
  { n: 'Ice cream', a: ['gelato', 'milkshake'], t: 'sugar satfat dairy' },
  { n: 'Pizza', a: [], t: 'sodium satfat refined dairy' },
  { n: 'French fries', a: ['fries', 'chips and fish', 'fish and chips'], t: 'fried sodium' },
  { n: 'Cheese', a: ['cheddar', 'mac and cheese'], t: 'dairy satfat sodium' },
  { n: 'Instant noodles', a: ['ramen', 'cup noodles', 'indomie', 'maggi'], t: 'sodium refined processed fried' },

  // Regional & home-cooked dishes
  { n: 'Fried plantain', a: ['dodo', 'plantain', 'maduros', 'tostones', 'kelewele'], t: 'potassium mag b6 fried', r: 'West African / Caribbean / Latin', s: ['Boiled plantain'] },
  { n: 'Boiled plantain', a: ['roasted plantain', 'boli'], t: 'potassium mag b6 fiber', r: 'West African / Caribbean' },
  { n: 'Jollof rice', a: ['jollof'], t: 'spicy refined potassium', r: 'West African', s: ['Brown rice', 'Moi moi'] },
  { n: 'Egusi soup', a: ['egusi'], t: 'protein iron mag satfat spicy', r: 'West African' },
  { n: 'Okra soup', a: ['okro soup', 'gumbo', 'bamia'], t: 'fiber mag warm hydrating', r: 'West African / Southern US' },
  { n: 'Moi moi', a: ['moin moin'], t: 'protein iron fiber', r: 'Nigerian' },
  { n: 'Akara', a: ['bean fritters', 'acaraje', 'koose'], t: 'protein iron fried', r: 'West African / Brazilian' },
  { n: 'Puff puff', a: ['mandazi', 'beignets', 'bofrot'], t: 'sugar fried refined', r: 'West / East African' },
  { n: 'Suya', a: ['kebab', 'grilled beef skewers', 'nyama choma'], t: 'spicy redmeat sodium protein', r: 'West / East African' },
  { n: 'Fufu', a: ['pounded yam', 'eba', 'banku', 'kenkey'], t: 'refined', r: 'West African' },
  { n: 'Ugali', a: ['sadza', 'nshima', 'pap'], t: 'refined', r: 'East / Southern African' },
  { n: 'Injera', a: ['teff'], t: 'iron fiber probiotic', r: 'Ethiopian / Eritrean' },
  { n: 'Pepper soup', a: ['goat pepper soup', 'fish pepper soup'], t: 'spicy warm hydrating protein', r: 'West African' },
  { n: 'Callaloo', a: ['efo riro', 'sukuma wiki', 'amaranth greens', 'saag'], t: 'iron mag calcium warm', r: 'Caribbean / African / South Asian' },
  { n: 'Jerk chicken', a: ['peri peri chicken', 'piri piri chicken'], t: 'spicy sodium lean protein', r: 'Caribbean / Southern African' },
  { n: 'Ackee and saltfish', a: ['saltfish', 'ackee'], t: 'sodium protein satfat', r: 'Jamaican' },
  { n: 'Rice and peas', a: ['rice and beans', 'gallo pinto', 'moros', 'rajma chawal', 'red red'], t: 'protein fiber iron', r: 'Caribbean / Latin / South Asian' },
  { n: 'Chana masala', a: ['chole', 'chickpea curry'], t: 'iron mag protein spicy', r: 'Indian' },
  { n: 'Palak paneer', a: ['saag paneer'], t: 'iron mag calcium dairy satfat', r: 'Indian' },
  { n: 'Curry', a: ['chicken curry', 'tikka masala', 'butter chicken', 'vindaloo'], t: 'spicy satfat warm', r: 'South Asian' },
  { n: 'Biryani', a: ['pulao', 'pilau'], t: 'spicy refined satfat', r: 'South Asian' },
  { n: 'Idli', a: ['idli sambar', 'sambar'], t: 'probiotic protein warm', r: 'South Indian' },
  { n: 'Dosa', a: ['masala dosa'], t: 'probiotic refined', r: 'South Indian' },
  { n: 'Chapati', a: ['roti', 'paratha', 'naan'], t: 'refined', r: 'South Asian / East African' },
  { n: 'Samosa', a: ['samosas', 'pakora', 'bhaji', 'spring rolls'], t: 'fried sodium refined', r: 'South Asian' },
  { n: 'Kitchari', a: ['khichdi', 'khichri'], t: 'protein fiber warm iron', r: 'Indian' },
  { n: 'Congee', a: ['rice porridge', 'jook', 'juk', 'lugaw'], t: 'warm hydrating', f: 'great', r: 'East / Southeast Asian' },
  { n: 'Miso soup', a: ['miso'], t: 'sodium warm probiotic', r: 'Japanese', s: ['Bone broth', 'Ginger tea'] },
  { n: 'Sushi', a: ['sashimi', 'maki'], t: 'omega3 refined sodium', r: 'Japanese' },
  { n: 'Pho', a: ['beef noodle soup'], t: 'warm hydrating protein sodium', r: 'Vietnamese', s: ['Chicken soup', 'Vegetable soup'] },
  { n: 'Tom yum', a: ['tom yum soup', 'hot and sour soup'], t: 'spicy warm hydrating antiinf sodium', r: 'Thai' },
  { n: 'Fried rice', a: ['nasi goreng', 'chow mein', 'lo mein', 'pad thai'], t: 'sodium fried refined', r: 'East / Southeast Asian' },
  { n: 'Kimchi', a: ['kimchee'], t: 'probiotic sodium spicy', r: 'Korean', s: ['Yogurt', 'Cucumber'] },
  { n: 'Bibimbap', a: [], t: 'protein fiber iron spicy', r: 'Korean' },
  { n: 'Dumplings', a: ['gyoza', 'momo', 'potstickers', 'dim sum'], t: 'refined sodium protein', r: 'East Asian' },
  { n: 'Tacos', a: ['taco', 'burrito', 'quesadilla'], t: 'refined sodium protein', r: 'Mexican' },
  { n: 'Arepa', a: ['arepas', 'pupusa', 'pupusas'], t: 'refined protein', r: 'Venezuelan / Colombian / Salvadoran' },
  { n: 'Tamales', a: ['tamale'], t: 'refined satfat', r: 'Mexican / Central American' },
  { n: 'Falafel', a: [], t: 'protein iron fried', r: 'Middle Eastern' },
  { n: 'Shawarma', a: ['gyro', 'doner kebab'], t: 'redmeat sodium satfat refined', r: 'Middle Eastern' },
  { n: 'Tabbouleh', a: ['fattoush'], t: 'hydrating antiinf fiber iron', r: 'Middle Eastern' },
  { n: 'Shakshuka', a: [], t: 'protein antiinf warm iron', r: 'North African / Middle Eastern' },

  // More West African dishes
  { n: 'Banga soup', a: ['palm nut soup', 'abenkwan'], t: 'protein warm satfat', r: 'West African' },
  { n: 'Bitterleaf soup', a: ['ofe onugbu', 'onugbu soup'], t: 'iron protein warm satfat', r: 'Nigerian' },
  { n: 'Kontomire stew', a: ['palava sauce', 'kontomire'], t: 'iron mag warm satfat', r: 'Ghanaian' },
  { n: 'Waakye', a: [], t: 'protein fiber iron', r: 'Ghanaian' },
  { n: 'Yam porridge', a: ['asaro', 'yam pottage'], t: 'potassium fiber warm', r: 'Nigerian' },
  { n: 'Chin chin', a: [], t: 'sugar fried refined', r: 'West African' },
  { n: 'Garden egg', a: ['african eggplant', 'eggplant', 'aubergine'], t: 'fiber hydrating', r: 'West African' },
  { n: 'Tiger nut drink', a: ['kunu', 'kunun aya', 'horchata de chufa'], t: 'fiber mag natsugar', r: 'West African' },
  { n: 'Ewedu soup', a: ['ewedu', 'jute leaf soup', 'molokhia'], t: 'iron fiber warm', r: 'Nigerian / Egyptian' },

  // Caribbean dishes
  { n: 'Curry goat', a: ['curried goat', 'curry mutton'], t: 'redmeat spicy satfat protein', r: 'Caribbean' },
  { n: 'Doubles', a: [], t: 'fried refined spicy protein', r: 'Trinidadian' },
  { n: 'Festival', a: ['festival dumpling', 'johnny cakes', 'fried dumplings'], t: 'fried sugar refined', r: 'Jamaican' },
  { n: 'Cornmeal porridge', a: ['cornmeal pap', 'polenta porridge'], t: 'warm fiber natsugar', r: 'Caribbean' },
  { n: 'Oxtail stew', a: ['oxtail', 'stew beef'], t: 'redmeat satfat sodium protein', r: 'Caribbean' },
  { n: 'Steamed fish', a: ['escovitch fish', 'steamed snapper'], t: 'omega3 lean protein warm', r: 'Caribbean' },
  { n: 'Breadfruit', a: ['roasted breadfruit', 'ulu'], t: 'potassium fiber', r: 'Caribbean / Pacific' },

  // More South Asian dishes
  { n: 'Poha', a: ['flattened rice', 'aval'], t: 'iron refined', r: 'Indian' },
  { n: 'Upma', a: ['rava upma'], t: 'refined warm', r: 'South Indian' },
  { n: 'Rasam', a: ['tomato rasam'], t: 'warm hydrating antiinf spicy', r: 'South Indian' },
  { n: 'Lassi', a: ['mango lassi', 'sweet lassi'], t: 'dairy probiotic sugar', r: 'South Asian' },
  { n: 'Sprouts salad', a: ['moong sprouts', 'sprouted moong', 'bean sprouts'], t: 'protein fiber iron hydrating', r: 'Indian' },
  { n: 'Raita', a: ['cucumber raita'], t: 'probiotic hydrating dairy', r: 'South Asian' },
  { n: 'Jeera water', a: ['cumin water', 'ajwain water'], t: 'debloat warm hydrating', r: 'Indian' },
  { n: 'Gulab jamun', a: ['jalebi', 'mithai'], t: 'sugar fried refined', r: 'South Asian' },

  // More East and Southeast Asian dishes
  { n: 'Seaweed salad', a: ['wakame', 'seaweed', 'nori'], t: 'mag iron sodium', r: 'Japanese / Korean' },
  { n: 'Edamame', a: ['soybeans', 'soy beans'], t: 'protein iron mag fiber', r: 'East Asian' },
  { n: 'Bubble tea', a: ['boba', 'milk tea', 'boba tea'], t: 'sugar lowcaffeine dairy processed', r: 'Taiwanese' },
  { n: 'Soft tofu stew', a: ['sundubu', 'sundubu jjigae', 'tofu soup'], t: 'spicy protein warm iron', r: 'Korean' },
  { n: 'Banh mi', a: ['banh mi sandwich'], t: 'refined sodium protein', r: 'Vietnamese' },
  { n: 'Laksa', a: ['curry laksa'], t: 'spicy satfat warm', r: 'Malaysian / Singaporean' },
  { n: 'Onigiri', a: ['rice ball'], t: 'refined sodium', r: 'Japanese' },
  { n: 'Fresh spring rolls', a: ['summer rolls', 'goi cuon', 'rice paper rolls'], t: 'hydrating fiber lean', r: 'Vietnamese' },
  { n: 'Green papaya salad', a: ['som tam', 'papaya salad'], t: 'spicy hydrating antiinf fiber', r: 'Thai / Lao' },
  { n: 'Barley tea', a: ['boricha', 'mugicha'], t: 'warm hydrating debloat', r: 'Korean / Japanese' },

  // Latin American dishes
  { n: 'Pozole', a: ['posole'], t: 'warm protein spicy sodium', r: 'Mexican' },
  { n: 'Ceviche', a: [], t: 'lean omega3 hydrating antiinf', r: 'Peruvian / Latin American' },
  { n: 'Empanadas', a: ['empanada', 'pastelitos'], t: 'fried refined satfat', r: 'Latin American' },
  { n: 'Horchata', a: ['rice milk drink'], t: 'sugar', r: 'Mexican' },
  { n: 'Yerba mate', a: ['mate', 'chimarrao'], t: 'caffeine antiinf warm', r: 'South American' },
  { n: 'Black bean soup', a: ['sopa de frijoles', 'frijoles'], t: 'iron mag fiber protein warm', r: 'Latin American' },
  { n: 'Chilaquiles', a: [], t: 'fried spicy refined', r: 'Mexican' },
  { n: 'Elote', a: ['mexican street corn', 'esquites'], t: 'sodium satfat dairy', r: 'Mexican' },
  { n: 'Agua fresca', a: ['aguas frescas'], t: 'natsugar hydrating', r: 'Mexican' },

  // Middle Eastern and North African dishes
  { n: 'Harira', a: ['harira soup'], t: 'iron protein warm fiber', r: 'Moroccan' },
  { n: 'Couscous', a: [], t: 'refined', r: 'North African' },
  { n: 'Moroccan mint tea', a: ['atay', 'maghrebi mint tea'], t: 'warm hydrating debloat natsugar', r: 'North African' },
  { n: 'Baba ganoush', a: ['moutabal', 'mutabbal'], t: 'fiber antiinf', r: 'Levantine' },
  { n: 'Mujaddara', a: ['mejadra', 'lentils and rice'], t: 'iron protein fiber', r: 'Levantine' },
  { n: 'Labneh', a: ['labne'], t: 'dairy probiotic satfat', r: 'Levantine' },
  { n: 'Baklava', a: [], t: 'sugar satfat refined', r: 'Middle Eastern / Turkish' },
  { n: 'Ful medames', a: ['ful', 'foul', 'fava beans'], t: 'iron protein fiber mag', r: 'Egyptian / Sudanese' },

  // East African dishes
  { n: 'Matoke', a: ['matooke', 'green banana stew'], t: 'potassium fiber warm', r: 'Ugandan / Kenyan' },
  { n: 'Githeri', a: [], t: 'protein fiber iron', r: 'Kenyan' },
  { n: 'Mukimo', a: [], t: 'potassium fiber', r: 'Kenyan' },
  { n: 'Fish stew', a: ['tilapia stew', 'fish curry', 'samaki'], t: 'omega3 protein warm', r: 'East African' },
  { n: 'Kachumbari', a: ['tomato onion salad', 'pico de gallo'], t: 'hydrating antiinf fiber', r: 'East African' },
  { n: 'Shiro', a: ['shiro wat'], t: 'iron protein spicy warm', r: 'Ethiopian / Eritrean' },

  // More drinks
  { n: 'Kombucha', a: [], t: 'probiotic carbonated natsugar lowcaffeine' },
  { n: 'Decaf coffee', a: ['decaf', 'decaffeinated coffee', 'decaf latte'], t: 'warm' },
  { n: 'Protein shake', a: ['protein smoothie', 'whey shake'], t: 'protein processed' },
  { n: 'Sports drink', a: ['gatorade', 'powerade', 'lucozade'], t: 'sugar sodium processed' },
  { n: 'Chocolate milk', a: ['milkshake chocolate'], t: 'sugar dairy calcium' },
  { n: 'Lemonade', a: [], t: 'sugar hydrating' },
  { n: 'Iced tea', a: ['sweet tea', 'bottled iced tea'], t: 'lowcaffeine sugar' },
  { n: 'Ginger turmeric shot', a: ['ginger shot', 'turmeric shot', 'wellness shot'], t: 'antiinf debloat' , f: 'great' },
  { n: 'Electrolyte water', a: ['oral rehydration', 'ors', 'electrolytes'], t: 'hydrating potassium mag' },

  // Breakfast foods
  { n: 'Breakfast cereal', a: ['cereal', 'corn flakes', 'frosted flakes', 'cheerios'], t: 'sugar refined processed' },
  { n: 'Granola', a: ['granola bar'], t: 'mag fiber natsugar' },
  { n: 'Pancakes', a: ['pancake', 'crepes', 'french toast'], t: 'refined sugar' },
  { n: 'Avocado toast', a: [], t: 'potassium mag fiber' },
  { n: 'Chia pudding', a: ['chia seed pudding'], t: 'omega3 mag fiber' },
  { n: 'Muesli', a: ['bircher muesli'], t: 'mag fiber iron' },
  { n: 'Waffles', a: ['waffle'], t: 'refined sugar satfat' },

  // More fruit, vegetables and snacks
  { n: 'Trail mix', a: ['nuts and raisins'], t: 'mag iron natsugar' },
  { n: 'Rice cakes', a: ['rice cake', 'rice crackers'], t: 'refined' },
  { n: 'Beetroot', a: ['beets', 'beet', 'beet juice'], t: 'iron antiinf fiber' },
  { n: 'Kiwi', a: ['kiwifruit'], t: 'antiinf fiber hydrating' },
  { n: 'Grapes', a: ['grape', 'raisins'], t: 'hydrating natsugar' },
  { n: 'Carrots', a: ['carrot', 'carrot sticks'], t: 'fiber antiinf hydrating' },
  { n: 'Tomatoes', a: ['tomato', 'cherry tomatoes'], t: 'antiinf hydrating potassium' },
  { n: 'Mushrooms', a: ['mushroom'], t: 'b6 fiber' },
];

// Words that change how a dish is judged, wherever they appear in a search.
const MODIFIERS = {
  fried: 'fried', 'deep fried': 'fried', crispy: 'fried', battered: 'fried',
  spicy: 'spicy', hot: null, 'extra spicy': 'spicy', chilli: 'spicy', chili: 'spicy', pepper: null,
  salty: 'sodium', salted: 'sodium', 'soy sauce': 'sodium',
  sweet: 'sugar', sugary: 'sugar', glazed: 'sugar', syrup: 'sugar', caramel: 'sugar',
  creamy: 'satfat', buttery: 'satfat', cheesy: 'satfat',
  iced: null,
  caffeinated: 'caffeine',
};

// Words that take a trigger away from the food they describe ("decaf coffee", "baked chips").
const REMOVERS = {
  decaf: ['caffeine', 'lowcaffeine'], decaffeinated: ['caffeine', 'lowcaffeine'], 'caffeine free': ['caffeine', 'lowcaffeine'],
  unsweetened: ['sugar', 'natsugar'], 'sugar free': ['sugar'], 'no sugar': ['sugar'], 'without sugar': ['sugar'],
  unsalted: ['sodium'], 'low sodium': ['sodium'], 'low salt': ['sodium'], 'no salt': ['sodium'],
  baked: ['fried'], grilled: ['fried'], steamed: ['fried'], roasted: ['fried'], 'air fried': ['fried'], boiled: ['fried'],
  mild: ['spicy'], 'not spicy': ['spicy'],
  'dairy free': ['dairy'], 'lactose free': ['dairy'], vegan: ['dairy'],
  'non alcoholic': ['alcohol'], 'alcohol free': ['alcohol'], 'zero alcohol': ['alcohol'],
  skinless: ['satfat'], lean: ['satfat'],
};

const SYMPTOMS = [
  { id: 'cramps',       label: 'Cramps',        full: 'Pelvic / abdominal cramps' },
  { id: 'backPain',     label: 'Lower back pain', full: 'Lower back pain' },
  { id: 'bloating',     label: 'Bloating',      full: 'Bloating' },
  { id: 'nausea',       label: 'Nausea',        full: 'Nausea' },
  { id: 'constipation', label: 'Constipation',  full: 'Constipation' },
  { id: 'diarrhea',     label: 'Diarrhoea',     full: 'Diarrhoea' },
  { id: 'headache',     label: 'Headache / dizziness', full: 'Headache or dizziness' },
  { id: 'fatigue',      label: 'Fatigue',       full: 'Fatigue' },
  { id: 'mood',         label: 'Mood changes',  full: 'Mood changes' },
];

const FLOWS = [
  { id: 'spotting', label: 'Spotting' },
  { id: 'light',    label: 'Light' },
  { id: 'medium',   label: 'Medium' },
  { id: 'heavy',    label: 'Heavy' },
];

// Food focus for each phase outside the period. Phases are estimates from the cycle length.
const PHASE_TIPS = {
  Follicular: { text: 'Energy usually rises after your period. Rebuild iron with leafy greens, beans and protein.', foods: ['Spinach', 'Lentils', 'Eggs', 'Quinoa'] },
  Ovulatory: { text: 'A good time for fibre and colourful fruit and vegetables.', foods: ['Berries', 'Broccoli', 'Grilled salmon', 'Salad'] },
  Luteal: { text: 'PMS often starts here. Magnesium and vitamin B6 can help with mood and bloating, so go easy on salt and sugar.', foods: ['Pumpkin seeds', 'Banana', 'Dark chocolate', 'Chickpeas'] },
};

// What tends to help each symptom: foods to check plus one practical tip.
const RELIEF = {
  cramps: { foods: ['Ginger tea', 'Banana', 'Pumpkin seeds', 'Grilled salmon'], tip: 'Warmth helps. Try a heat pad on your lower belly and a warm drink.' },
  backPain: { foods: ['Grilled salmon', 'Pumpkin seeds', 'Golden milk'], tip: 'Gentle stretching and a heat pad on your lower back can ease the ache.' },
  bloating: { foods: ['Peppermint tea', 'Cucumber', 'Watermelon', 'Papaya'], tip: 'Go easy on salt and fizzy drinks, and keep sipping water.' },
  nausea: { foods: ['Ginger tea', 'Congee', 'Banana', 'Peppermint tea'], tip: 'Small, plain meals and sips of ginger or peppermint tea usually sit best.' },
  constipation: { foods: ['Oatmeal', 'Papaya', 'Chia pudding', 'Berries'], tip: 'Fibre plus plenty of water keeps things moving.' },
  diarrhea: { foods: ['Banana', 'Congee', 'Electrolyte water', 'Bone broth'], tip: 'Replace fluids and salts, and choose bland foods for now.' },
  headache: { foods: ['Water', 'Electrolyte water', 'Almonds', 'Spinach'], tip: 'Dehydration and low magnesium are common culprits. Start with a big glass of water.' },
  fatigue: { foods: ['Lentil soup', 'Spinach', 'Eggs', 'Dates'], tip: 'Iron-rich foods replace what you lose. Pair them with vitamin C, such as an orange.' },
  mood: { foods: ['Dark chocolate', 'Banana', 'Grilled salmon', 'Oatmeal'], tip: 'Regular meals with slow carbs and omega-3s can soften mood swings.' },
};

// Non-food things people try for period pain, logged so the Wrap-Up can compare them.
const REMEDIES = ['Heat pad', 'Pain reliever', 'Rest', 'Gentle exercise', 'Warm bath', 'Stretching', 'Massage', 'Extra sleep'];

const MEALS = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Drink'];

const VERDICTS = {
  great:    { label: 'Great choice',       icon: '✓', rank: 2 },
  moderate: { label: 'Eat in moderation',  icon: '~', rank: 1 },
  avoid:    { label: 'Best to avoid today', icon: '!', rank: 0 },
};
